import { Inject, Injectable } from "@nestjs/common";
import { Secret } from "@pitrus/core";
import { desc, eq } from "drizzle-orm";
import type { z } from "zod";

import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, auditLog, settings } from "../database/schema.js";
import type { KeyOpening } from "../keys/key-opening.js";
import { KeysService, type Actor } from "../keys/keys.service.js";
import { PlatformKeyHolder } from "../keys/platform-key-holder.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { ApiError } from "../security/api-error.js";
import {
  type AlertChannel,
  alertChannel,
  type alertChannelInput,
  type PlatformAccess,
  platformAccess,
  type SealedPlatformKey,
  type Storage,
  storage,
  type StorageAccess,
  type storageInput,
} from "./settings.js";
import { SettingsTrials } from "./settings-trials.js";

type Name = (typeof settings.$inferSelect)["name"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Whether a change may only fill an empty place: the signature of the browser confirmed it, and not the person, whose
 * confirmation replaces a setting (docs/adr/0057). Checked in the transaction that writes.
 */
type OnlyIfEmpty = boolean;

/**
 * The settings of the installation. The storage secret key and the alert address stay in the tool data, readable
 * by its owner only (docs/adr/0012): the interface uses them on its own, to watch the agents and to alert, so no
 * person can be asked to unlock them, and a key to encrypt them would sit next to them. The API never sends them back.
 */
@Injectable()
export class SettingsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(PlatformKeyHolder) private readonly platformKeys: PlatformKeyHolder,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(SettingsTrials) private readonly trials: SettingsTrials,
  ) {}

  /** What of the first visit is in place: the settings alone, the rest is the keys'. */
  inPlace(): { readonly storage: boolean; readonly platformAccess: boolean; readonly alertChannel: boolean } {
    return {
      storage: this.read("storage", storage) !== undefined,
      platformAccess: this.platformAccess() !== undefined,
      alertChannel: this.read("alert_channel", alertChannel) !== undefined,
    };
  }

  platformAccess(): PlatformAccess | undefined {
    return this.read("platform_access", platformAccess);
  }

  /**
   * Sets how Pitrus reaches the platform. Leaving the sealed mode, or moving the panel's address, deletes the sealed
   * key: it was sealed for the panel it was made on, and a key handed over must not go to an address set since. Any
   * change forgets the keys handed over. The panel's address is required but by hand, and follows the rule of the
   * outbound addresses (docs/adr/0028). With `sealed`, the browser sealed a key for this very address, which the person
   * confirmed: the key is tried there first, then its copies are kept, and never the key (docs/adr/0057).
   */
  async setPlatformAccess(
    actor: Actor,
    value: PlatformAccess,
    sealed?: SealedPlatformKey,
    onlyIfEmpty: OnlyIfEmpty = false,
  ): Promise<void> {
    if (value.mode !== "manual" && value.panelUrl === null) {
      throw new ApiError("panel_address_missing");
    }
    if (sealed !== undefined && value.mode !== "sealed") {
      throw new ApiError("platform_key_not_used");
    }
    const previous = this.platformAccess();
    if (onlyIfEmpty && previous !== undefined) {
      throw new ApiError("confirmation_required");
    }
    if (value.panelUrl !== null) {
      await this.outbound.check(value.panelUrl);
      if (sealed !== undefined) await this.trials.platform(value.panelUrl, Secret.of(sealed.key));
    }
    this.database.transaction((tx) => {
      this.write(tx, "platform_access", value, onlyIfEmpty);
      if (sealed !== undefined) {
        this.keys.replacePlatformKey(tx, actor, sealed.copies);
      } else if (value.mode !== "sealed" || previous?.panelUrl !== value.panelUrl) {
        this.keys.forgetPlatformKey(tx);
      }
    });
    if (previous?.mode !== value.mode || previous.panelUrl !== value.panelUrl) {
      this.platformKeys.releaseAll();
    }
    this.audit.record("platform_access_changed", actor, { mode: value.mode, panelUrl: value.panelUrl });
    if (sealed !== undefined) {
      this.audit.record("platform_key_sealed", actor, {});
    }
  }

  /** Keeps the platform key the browser sealed, in place of the one before, once the platform accepted it. */
  async sealPlatformKey(actor: Actor, sealed: SealedPlatformKey): Promise<void> {
    const access = this.platformAccess();
    if (access?.mode !== "sealed" || access.panelUrl === null) {
      throw new ApiError("platform_key_not_used");
    }
    await this.trials.platform(access.panelUrl, Secret.of(sealed.key));
    this.keys.sealPlatformKey(actor, sealed.copies);
  }

  /** Sets how often Pitrus asks for the keys (docs/adr/0054); what it changes for the sessions is the caller's. */
  setKeyOpening(actor: Actor, value: KeyOpening): void {
    this.database.transaction((tx) => {
      this.write(tx, "key_opening", value);
    });
    this.audit.record("key_opening_changed", actor, value);
  }

  /** The storage as the screens show it: whether a secret key is set, never the key. */
  storage(): (Omit<Storage, "secretAccessKey"> & { secretAccessKeySet: true }) | undefined {
    const value = this.read("storage", storage);
    if (value === undefined) {
      return undefined;
    }
    const { secretAccessKey: _secret, ...shown } = value;
    return { ...shown, secretAccessKeySet: true };
  }

  /** The storage with its secret key, for the steps that reach it (monitoring, tool backups, retention). */
  storageAccess(): StorageAccess | undefined {
    const value = this.read("storage", storage);
    return value === undefined ? undefined : { ...value, secretAccessKey: Secret.of(value.secretAccessKey) };
  }

  /**
   * Sets the storage. The secret key may be left out to keep the one set, unless the address, the region, the path
   * style (which changes the host called), the bucket or the access key ID change: a key set for one place does not
   * follow the settings to another. The address follows the rule of the outbound addresses (docs/adr/0028). A new
   * place or a new key is tried before it is saved, a small object written and read back (docs/adr/0057).
   */
  async setStorage(
    actor: Actor,
    given: z.input<typeof storageInput>,
    { namesConfirmed = false, onlyIfEmpty = false }: { namesConfirmed?: boolean; onlyIfEmpty?: OnlyIfEmpty } = {},
  ): Promise<void> {
    const input = { ...given, keepDays: given.keepDays ?? 30 };
    const previous = this.read("storage", storage);
    if (onlyIfEmpty && previous !== undefined) {
      throw new ApiError("confirmation_required");
    }
    const sameAccess =
      previous?.endpoint === input.endpoint &&
      previous.region === input.region &&
      previous.pathStyle === input.pathStyle &&
      previous.bucket === input.bucket &&
      previous.accessKeyId === input.accessKeyId;
    const secretAccessKey = input.secretAccessKey ?? (sameAccess ? previous.secretAccessKey : undefined);
    if (secretAccessKey === undefined) {
      throw new ApiError("storage_secret_missing");
    }
    await this.outbound.check(input.endpoint);
    if (!sameAccess || previous.prefix !== input.prefix || secretAccessKey !== previous.secretAccessKey) {
      await this.trials.storage({ ...input, secretAccessKey: Secret.of(secretAccessKey) });
    }
    // The agents' own keys are limited to their folder of one bucket: they do not follow the storage elsewhere.
    const moved = previous !== undefined && (previous.endpoint !== input.endpoint || previous.bucket !== input.bucket);
    this.database.transaction((tx) => {
      this.write(tx, "storage", { ...input, secretAccessKey } satisfies Storage, onlyIfEmpty);
      if (moved) tx.update(agents).set({ storageAccessKeyId: null, storageSecretKey: null }).run();
    });
    this.recordStorage(actor, input, namesConfirmed);
  }

  private recordStorage(actor: Actor, value: Omit<Storage, "secretAccessKey">, namesConfirmed: boolean): void {
    this.audit.record("storage_changed", actor, {
      retention: value.retention,
      keepDays: value.keepDays,
      endpoint: value.endpoint,
      bucket: value.bucket,
      prefix: value.prefix,
      accessKeyId: value.accessKeyId,
      // That the names were typed, never the names: the log records the fact (docs/adr/0035).
      ...(namesConfirmed ? { namesConfirmed: true } : {}),
    });
  }

  /**
   * Sets who deletes old backups and how many days stay restorable, the rest of the storage as saved. Refused before
   * the storage is saved: the retention is a setting of a place.
   */
  setRetention(actor: Actor, given: Pick<Storage, "retention" | "keepDays">, namesConfirmed = false): void {
    const previous = this.read("storage", storage);
    if (previous === undefined) {
      throw new ApiError("storage_missing");
    }
    const value = { ...previous, retention: given.retention, keepDays: given.keepDays } satisfies Storage;
    this.database.transaction((tx) => {
      this.write(tx, "storage", value);
    });
    this.recordStorage(actor, value, namesConfirmed);
  }

  /**
   * Since when the storage keeps the choice of who deletes old backups, the kept duration and the place it has now:
   * the first of the latest saves of the storage that all kept them, or the latest restore of the tool data after it,
   * which brings back settings older than the server's. Undefined without any save. Pitrus deletes nothing in the 24
   * hours that follow, the backups of the databases (docs/adr/0035) as the tool backups (docs/adr/0032): a change of
   * settings deletes nothing at once.
   */
  deletingSince(): Date | undefined {
    const changes = this.database
      .select({ at: auditLog.at, details: auditLog.details })
      .from(auditLog)
      .where(eq(auditLog.action, "storage_changed"))
      .orderBy(desc(auditLog.id))
      .all();
    let since: string | undefined;
    let established: string | undefined;
    for (const change of changes) {
      const details = change.details as Readonly<Record<string, unknown>>;
      const choice = ["retention", "keepDays", "endpoint", "bucket", "prefix"]
        .map((name) => String(details[name]))
        .join("\n");
      established ??= choice;
      if (choice !== established) break;
      since = change.at;
    }
    if (since === undefined) return undefined;
    const restored = this.database
      .select({ at: auditLog.at })
      .from(auditLog)
      .where(eq(auditLog.action, "tool_restored"))
      .orderBy(desc(auditLog.id))
      .get();
    return new Date(restored !== undefined && restored.at > since ? restored.at : since);
  }

  alertChannel(): { format: AlertChannel["format"]; urlSet: true } | undefined {
    const value = this.read("alert_channel", alertChannel);
    return value === undefined ? undefined : { format: value.format, urlSet: true };
  }

  /** The address of the alert channel, for the step that sends alerts. */
  alertAddress(): { readonly format: AlertChannel["format"]; readonly url: Secret } | undefined {
    const value = this.read("alert_channel", alertChannel);
    return value === undefined ? undefined : { format: value.format, url: Secret.of(value.url) };
  }

  /** Sets the alert channel. Its address follows the rule of the outbound addresses (docs/adr/0028). */
  async setAlertChannel(
    actor: Actor,
    input: z.infer<typeof alertChannelInput>,
    onlyIfEmpty: OnlyIfEmpty = false,
  ): Promise<void> {
    const url = await this.alertUrl(input);
    this.database.transaction((tx) => {
      this.write(tx, "alert_channel", { format: input.format, url } satisfies AlertChannel, onlyIfEmpty);
    });
    this.audit.record("alert_channel_changed", actor, { format: input.format });
  }

  /** Sends a trial message to the address given, or to the one saved, and keeps nothing (docs/adr/0057). */
  async tryAlertChannel(input: z.infer<typeof alertChannelInput>): Promise<void> {
    await this.trials.alert(Secret.of(await this.alertUrl(input)), input.format);
  }

  private async alertUrl(input: z.infer<typeof alertChannelInput>): Promise<string> {
    const url = input.url ?? this.read("alert_channel", alertChannel)?.url;
    if (url === undefined) {
      throw new ApiError("invalid_request", { field: "url" });
    }
    await this.outbound.check(url);
    return url;
  }

  private read<T>(name: Name, schema: z.ZodType<T>): T | undefined {
    const row = this.database.select({ value: settings.value }).from(settings).where(eq(settings.name, name)).get();
    if (row === undefined) {
      return undefined;
    }
    const parsed = schema.safeParse(row.value);
    // A value the schema no longer reads is treated as unset, and never quoted: it may hold a secret.
    return parsed.success ? parsed.data : undefined;
  }

  private write(tx: Transaction, name: Name, value: unknown, onlyIfEmpty: OnlyIfEmpty = false): void {
    const updatedAt = this.clock.now().toISOString();
    if (onlyIfEmpty && tx.select({ name: settings.name }).from(settings).where(eq(settings.name, name)).get()) {
      throw new ApiError("confirmation_required");
    }
    tx.insert(settings)
      .values({ name, value, updatedAt })
      .onConflictDoUpdate({ target: settings.name, set: { value, updatedAt } })
      .run();
  }
}
