<script setup lang="ts">
// The administrators (architecture, section 6): how each one signs in and what that protects, since the least protected
// account is worth the whole installation (docs/adr/0057); who can open the backups, once their account was compared
// aloud with its owner (docs/adr/0011). Removing one types their name (docs/adr/0035).
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { type AccountRef, api, type ErrorCode, type KeysOverview, type RemovedAccount, type WaysIn } from "../api.js";
import ErrorMessage from "../components/ErrorMessage.vue";
import { waysOf, weakestOf, WAYS } from "../components/visit/ways.js";
import { useTexts } from "../i18n/index.js";
import {
  type MenuAction,
  type TableColumn,
  UiAvatar,
  UiBanner,
  UiButton,
  UiCheckbox,
  UiConfirmDialog,
  UiCopyValue,
  UiDialog,
  UiMenu,
  UiPageHeader,
  UiStatus,
  UiTable,
  UiTag,
} from "../kit/index.js";
import { backupsClosedTo } from "../keys/closed.js";
import { fingerprint } from "../keys/fingerprint.js";
import { shareWith } from "../keys/flows.js";
import { confirmation } from "../keys/unlock.js";
import { errorCode } from "../passkeys.js";
import { refresh, state } from "../session.js";

const { t, date, dateTime, server, locale } = useTexts();
const router = useRouter();
const accounts = ref<Account[]>([]);
const invitation = ref<{ link: string; expiresAt: string }>();
const busy = ref(false);
const error = ref<ErrorCode>();
const keys = ref<KeysOverview>();
const shared = ref<string>();
/** The fingerprints of the account keys, by account: what the person compares with each owner. */
const fingerprints = ref<Record<string, string>>({});
/** Whether the person says the owner read them the fingerprint of the account being verified. */
const checked = ref(false);
/** The account whose key is being verified, then shared with, in its dialog. */
const verifying = ref<string>();
/** The account whose removal dialog is open, and what the last removal left to do. */
const removing = ref<string>();
const removed = ref<{ name: string; result: RemovedAccount }>();

type Holder = KeysOverview["administrators"][number];
type Account = AccountRef & { readonly createdAt: string; readonly waysIn: WaysIn };

const platform = computed(() => state.installation?.platform ?? "");

async function load(): Promise<void> {
  try {
    [accounts.value, keys.value] = await Promise.all([api.accounts().then((list) => list.accounts), api.keys()]);
    const found: Record<string, string> = {};
    for (const administrator of keys.value.administrators) {
      if (administrator.publicKey !== null) {
        found[administrator.id] = await fingerprint(administrator.publicKey);
      }
    }
    fingerprints.value = found;
  } catch (failure) {
    error.value = errorCode(failure);
  }
}

onMounted(load);

function holder(id: string): Holder | undefined {
  return keys.value?.administrators.find((administrator) => administrator.id === id);
}

/** When the account key of this administrator was replaced, or else made. */
function keyDate(id: string): string {
  const found = holder(id);
  const at = found?.replacedAt ?? found?.keyCreatedAt;
  return at === null || at === undefined ? "" : dateTime(at);
}

/** Whether Pitrus keeps nothing sealed at all: neither the master key nor the platform key. */
function nothingSealed(): boolean {
  return keys.value?.masterKey?.kept !== true && keys.value?.platformKeySealed !== true;
}

/**
 * Whether this administrator holds a secret that the other one lacks, and can receive it; or, while nothing at all is
 * sealed, whether this administrator, whose own key is confirmed, can vouch for the other's key.
 */
function canShareWith(other: Holder | undefined): other is Holder & { publicKey: string } {
  const own = holder(state.session?.account.id ?? "");
  if (own === undefined || other === undefined || other.id === own.id || other.publicKey === null) {
    return false;
  }
  if (nothingSealed()) {
    return own.keyConfirmed && !other.keyConfirmed;
  }
  return (own.masterKey && !other.masterKey) || (own.platformKey && !other.platformKey);
}

async function share(other: Holder & { publicKey: string }): Promise<void> {
  busy.value = true;
  error.value = undefined;
  shared.value = undefined;
  try {
    const masterKey = keys.value?.masterKey;
    const own = holder(state.session?.account.id ?? "");
    if (own === undefined) {
      return;
    }
    await shareWith(
      other,
      own,
      masterKey?.kept === true ? masterKey.publicKey : undefined,
      !other.keyConfirmed && checked.value,
    );
    checked.value = false;
    verifying.value = undefined;
    // The warning of a replaced key, on every page, goes once its new key is checked.
    await refresh();
    shared.value = other.id;
    await load();
  } catch (failure) {
    error.value = errorCode(failure);
    // Without the passphrase, the window stays open, to try again or give up.
    if (error.value !== "unlock_cancelled") {
      verifying.value = undefined;
    }
  } finally {
    busy.value = false;
  }
}

/** Removes another administrator, then says what they could open (architecture, section 6). */
async function remove(account: AccountRef, typed: string): Promise<void> {
  busy.value = true;
  error.value = undefined;
  removed.value = undefined;
  try {
    const result = await api.removeAccount(account.id, typed, await confirmation("administratorRemoval"));
    removing.value = undefined;
    removed.value = { name: account.name, result };
    await load();
  } catch (failure) {
    removing.value = undefined;
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}

const own = computed(() => state.session?.account.id);
const columns = computed<TableColumn[]>(() => [
  { key: "name", label: t("administrators.administrator") },
  { key: "ways", label: t("administrators.signsIn") },
  { key: "protection", label: t("administrators.protection") },
  { key: "backups", label: t("administrators.backups") },
  { key: "actions", label: t("administrators.actions"), hideLabel: true, align: "end" },
]);
/** The accounts made without an account key, others than one's own: an account nobody invited shows that way. */
const withoutKey = computed(() =>
  keys.value === undefined
    ? []
    : accounts.value.filter((account) => account.id !== own.value && !holder(account.id)?.publicKey),
);
/** The accounts a password alone opens: whoever finds it holds the whole installation. */
const weak = computed(() => accounts.value.filter(({ waysIn }) => weakestOf(waysIn) === "password"));
function waysText(waysIn: WaysIn): string {
  const names = waysOf(waysIn).map((way) => t(WAYS[way].name));
  return new Intl.ListFormat(locale.value, { type: "conjunction" }).format(names);
}
const verified = computed(() => accounts.value.find((account) => account.id === verifying.value));
const verifiedName = computed(() => verified.value?.name ?? "");
const verifiedHolder = computed(() => (verifying.value === undefined ? undefined : holder(verifying.value)));

function menu(account: Account): MenuAction[] {
  return [
    {
      label: t("administrators.removeOne", { name: account.name }),
      confirms: true,
      danger: true,
      select: () => {
        removing.value = account.id;
      },
    },
  ];
}

function verify(account: Account): void {
  checked.value = false;
  shared.value = undefined;
  error.value = undefined;
  verifying.value = account.id;
}

async function invite(): Promise<void> {
  busy.value = true;
  error.value = undefined;
  try {
    const created = await api.createInvitation(await confirmation("invitation"));
    invitation.value = {
      link: `${window.location.origin}/invitation#${created.token}`,
      expiresAt: created.expiresAt,
    };
  } catch (failure) {
    error.value = errorCode(failure);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiPageHeader :title="t('administrators.title')" :subtitle="t('administrators.intro')">
    <template #actions>
      <UiButton variant="primary" icon="plus" :loading="busy && !invitation" :disabled="busy" @click="invite">
        {{ t("administrators.invite") }}
      </UiButton>
    </template>
  </UiPageHeader>
  <ErrorMessage v-if="verifying === undefined" :code="error" />
  <div class="stack">
    <UiBanner v-for="account in withoutKey" :key="account.id" data-testid="account-without-key">
      {{ t("administrators.noKeyWarning", { name: account.name, date: dateTime(account.createdAt) }) }}
    </UiBanner>
    <UiBanner v-for="account in weak" :key="account.id" class="weak" tone="warn" data-testid="weak-account">
      {{ account.id === own ? t("administrators.weakOwn") : t("administrators.weak", { name: account.name }) }}
      <template v-if="account.id === own" #action>
        <RouterLink :to="{ name: 'security-ways' }">{{ t("security.open") }}</RouterLink>
      </template>
    </UiBanner>
    <section v-if="removed" class="removed" role="status" data-testid="removed-administrator">
      <template v-if="removed.result.heldPlatformKey || removed.result.heldMasterKey || removed.result.agents.length">
        <div class="stack-sm">
          <h2 class="removed__title">{{ t("administrators.removedTitle", { name: removed.name }) }}</h2>
          <p class="small muted">{{ t("administrators.removedIntro") }}</p>
        </div>
        <ol class="removed__steps">
          <li v-if="removed.result.heldPlatformKey">
            <p class="small">
              <strong>{{ t("administrators.removedPlatformKeyLead", { platform }) }}</strong>
              {{ t("administrators.removedPlatformKey", { platform }) }}
            </p>
            <UiButton size="sm" @click="router.push({ name: 'settings', hash: '#access' })">
              {{ t("administrators.toAccess") }}
            </UiButton>
          </li>
          <li v-for="agent in removed.result.agents" :key="agent.id">
            <p class="small">
              <strong>{{ t("administrators.removedAgentLead", { server: server(agent.serverName) }) }}</strong>
              {{ t("administrators.removedAgent") }}
            </p>
            <UiButton size="sm" @click="router.push({ name: 'agents' })">{{ t("administrators.toAgents") }}</UiButton>
          </li>
          <li v-if="removed.result.heldMasterKey">
            <p class="small">
              <strong>{{ t("administrators.removedMasterKeyLead") }}</strong>
              {{ t("administrators.removedMasterKey") }}
            </p>
          </li>
        </ol>
      </template>
      <p v-else class="small">{{ t("administrators.removedNothing", { name: removed.name }) }}</p>
    </section>
    <div v-if="invitation" class="invitation stack-sm">
      <UiCopyValue :label="t('administrators.linkLabel')" :value="invitation.link" data-testid="invitation-link" />
      <p class="subtle small">{{ t("administrators.inviteHint", { date: dateTime(invitation.expiresAt) }) }}</p>
    </div>
    <UiTable
      v-if="keys"
      stacked
      :caption="t('administrators.title')"
      :columns="columns"
      :rows="accounts"
      :row-key="(account) => account.id"
      :row-attributes="(account) => ({ 'data-testid': `administrator-${account.name}` })"
      data-testid="administrators"
    >
      <template #cell-name="{ row }">
        <span class="who">
          <UiAvatar :name="row.name" />
          <span class="who__words">
            <span class="who__name">
              <strong>{{ row.name }}</strong>
              <UiTag v-if="row.id === own" words>{{ t("administrators.you") }}</UiTag>
            </span>
            <span class="small muted">{{ t("administrators.createdOn", { date: date(row.createdAt) }) }}</span>
          </span>
        </span>
      </template>
      <template #cell-ways="{ row }">{{ waysText(row.waysIn) }}</template>
      <template #cell-protection="{ row }">
        <template v-for="way in [weakestOf(row.waysIn)]" :key="way">
          <strong v-if="way" :class="{ low: WAYS[way].level === 1 }">{{ t(WAYS[way].strength) }}</strong>
        </template>
      </template>
      <template #cell-backups="{ row }">
        <span class="key">
          <UiStatus v-if="!holder(row.id)?.publicKey" tone="none">{{ t("administrators.noAccountKey") }}</UiStatus>
          <template v-else-if="!holder(row.id)?.keyConfirmed && row.id !== own">
            <UiStatus v-if="holder(row.id)?.replacedAt" tone="warn">
              {{ t("administrators.keyReplaced", { date: keyDate(row.id) }) }}
            </UiStatus>
            <UiStatus v-else tone="warn">{{ t("administrators.keyCreated") }}</UiStatus>
          </template>
          <UiStatus v-else-if="backupsClosedTo(keys, row.id)" tone="none">
            {{ t("administrators.backupsClosed") }}
          </UiStatus>
          <UiStatus v-else tone="ok">
            {{ keys.masterKey?.kept === false ? t("administrators.backupsWithFile") : t("administrators.backupsOpen") }}
          </UiStatus>
          <UiTag v-if="holder(row.id)?.platformKey" words>
            {{ t("administrators.holdsPlatformKey", { platform }) }}
          </UiTag>
          <span v-if="shared === row.id" class="subtle small" role="status">{{ t("administrators.shared") }}</span>
          <UiButton v-if="canShareWith(holder(row.id))" size="sm" :disabled="busy" @click="verify(row)">
            {{ holder(row.id)?.keyConfirmed ? t("administrators.share") : t("administrators.verify") }}
          </UiButton>
        </span>
      </template>
      <template #cell-actions="{ row }">
        <span v-if="row.id !== own" :data-testid="`remove-${row.name}`">
          <UiMenu :label="t('administrators.actionsOf', { name: row.name })" :items="menu(row)" />
        </span>
      </template>
    </UiTable>
  </div>

  <UiDialog
    :open="verifying !== undefined"
    :title="
      verifiedHolder?.keyConfirmed
        ? t('administrators.shareTitle', { name: verifiedName })
        : t('administrators.verifyTitle', { name: verifiedName })
    "
    :description="verifiedHolder?.keyConfirmed ? t('administrators.shareIntro') : t('administrators.verifyIntro')"
    @update:open="(open) => (verifying = open ? verifying : undefined)"
  >
    <div v-if="verified && !verifiedHolder?.keyConfirmed" class="stack">
      <p class="fingerprint mono" :data-testid="`fingerprint-${verified.name}`">{{ fingerprints[verified.id] }}</p>
      <UiCheckbox v-model="checked" :label="t('administrators.checkFingerprint', { name: verified.name })" />
      <p class="small muted">{{ t("administrators.verifyThen", { name: verified.name }) }}</p>
    </div>
    <ErrorMessage :code="error" />
    <template #actions>
      <UiButton variant="ghost" :disabled="busy" @click="verifying = undefined">{{ t("kit.cancel") }}</UiButton>
      <UiButton
        variant="primary"
        :loading="busy"
        :disabled="!verifiedHolder?.keyConfirmed && !checked"
        @click="share(verifiedHolder as Holder & { publicKey: string })"
      >
        {{
          verifiedHolder?.keyConfirmed
            ? t("administrators.share")
            : nothingSealed()
              ? t("administrators.vouch")
              : t("administrators.vouchAndShare")
        }}
      </UiButton>
    </template>
  </UiDialog>

  <UiConfirmDialog
    v-for="account in accounts.filter((candidate) => candidate.id !== own)"
    :key="account.id"
    :open="removing === account.id"
    :title="t('administrators.removeTitle', { name: account.name })"
    :description="t('administrators.removeDescription', { name: account.name })"
    :name="account.name"
    :confirm-label="t('administrators.removeConfirm')"
    :busy="busy"
    @update:open="(open) => (removing = open ? account.id : undefined)"
    @confirm="(typed: string) => remove(account, typed)"
  />
</template>

<style scoped>
/* Off the line under the title. */
.weak:first-child {
  margin-top: 16px;
}

.removed {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  border: 1px solid color-mix(in srgb, var(--warn) 45%, transparent);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--warn) 7%, transparent);
}

.removed__title {
  font-size: 14px;
}

.removed__steps {
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;
}

.removed__steps li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
  counter-increment: step;
}

.removed__steps li::before {
  width: 16px;
  flex: none;
  color: var(--subtle);
  font-family: var(--font-mono);
  font-size: 12px;
  content: counter(step);
}

.removed__steps li p {
  flex: 1;
}

.who,
.who__name,
.key {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.who__words {
  display: flex;
  flex-direction: column;
}

.low {
  color: var(--err);
}

.fingerprint {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--raised);
  font-size: 20px;
  letter-spacing: 0.04em;
  text-align: center;
}
</style>
