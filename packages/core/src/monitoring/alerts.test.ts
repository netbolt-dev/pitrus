import { describe, expect, it } from "vitest";

import { agentId, databaseId } from "../repository/layout.js";
import {
  AGENT_ALERT_KINDS,
  type Alert,
  ALERT_REPEAT,
  alertDescription,
  alertRequest,
  alertKey,
  alertsDue,
  alertTrialRequest,
  INTERFACE_ALERT_KINDS,
} from "./alerts.js";

const TIME = new Date(Date.UTC(2026, 11, 19, 10, 0, 0));
const ALERT: Alert = {
  kind: "backup-failing",
  agent: agentId("agent-1"),
  database: databaseId("orders"),
  databaseName: "orders",
  time: TIME,
};

function bodyOf(alert: Alert, format: "discord" | "slack" | "json"): unknown {
  const request = alertRequest(alert, format);
  expect(request.contentType).toBe("application/json");
  return JSON.parse(request.body);
}

describe("an alert", () => {
  it("has a neutral sentence for each kind, the agent's and the interface's apart", () => {
    const kinds = [...AGENT_ALERT_KINDS, ...INTERFACE_ALERT_KINDS];
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const kind of kinds) expect(alertDescription(kind)).toMatch(/^[A-Z].+\.$/u);
  });

  it("posts as plain JSON the agent, the database, the kind, the sentence and the time", () => {
    expect(bodyOf(ALERT, "json")).toEqual({
      kind: "backup-failing",
      agent: "agent-1",
      database: "orders",
      databaseName: "orders",
      message: "A backup of the database keeps failing.",
      time: "2026-12-19T10:00:00.000Z",
    });
    expect(bodyOf({ kind: "repository-damaged", time: TIME }, "json")).toEqual({
      kind: "repository-damaged",
      message: alertDescription("repository-damaged"),
      time: "2026-12-19T10:00:00.000Z",
    });
  });

  it("posts a text to Discord that mentions no one, and to Slack", () => {
    const discord = bodyOf(ALERT, "discord") as { content: string; allowed_mentions: unknown };
    expect(discord.allowed_mentions).toEqual({ parse: [] });
    expect(discord.content).toBe(
      "Pitrus: A backup of the database keeps failing.\nOn database orders (orders), of agent agent-1.\nbackup-failing, 2026-12-19T10:00:00.000Z",
    );
    expect(bodyOf(ALERT, "slack")).toEqual({ text: discord.content });
  });

  it("says where the platform shows the database, when known, which tells two of the same name apart", () => {
    const placed = { ...ALERT, databasePlace: ["Storefront", "production"] };
    expect(bodyOf(placed, "json")).toMatchObject({
      databaseName: "orders",
      databasePlace: ["Storefront", "production"],
    });
    for (const format of ["discord", "slack"] as const) {
      expect(JSON.stringify(bodyOf(placed, format))).toContain(
        "On database orders (orders), in Storefront / production, of agent agent-1.",
      );
    }
    const forged = { ...ALERT, databasePlace: ["@everyone", "https://phish.invalid/login"] };
    const text = JSON.stringify(bodyOf(forged, "slack"));
    expect(text).not.toMatch(/@|https:\/\//u);
    expect(bodyOf({ ...ALERT, databasePlace: [] }, "slack")).toEqual(bodyOf(ALERT, "slack"));
  });

  it("names the agent when the failure is its own, not a database's, in each format", () => {
    const own: Alert = { kind: "upload-failing", agent: agentId("agent-1"), time: TIME };
    expect(bodyOf(own, "json")).toEqual({
      kind: "upload-failing",
      agent: "agent-1",
      message: alertDescription("upload-failing"),
      time: "2026-12-19T10:00:00.000Z",
    });
    const text =
      "Pitrus: " +
      alertDescription("upload-failing") +
      "\nOn agent agent-1 itself.\nupload-failing, 2026-12-19T10:00:00.000Z";
    expect(bodyOf(own, "discord")).toMatchObject({ content: text });
    expect(bodyOf(own, "slack")).toEqual({ text });
    expect((bodyOf({ kind: "repository-damaged", time: TIME }, "slack") as { text: string }).text).toContain(
      "On the repository.",
    );
  });

  it("keeps out of a chat message what a name could format or mention with", () => {
    const named = { ...ALERT, databaseName: "@everyone <!channel> **orders**" };
    for (const format of ["discord", "slack"] as const) {
      const text = JSON.stringify(bodyOf(named, format));
      expect(text).not.toMatch(/[@<>*]/u);
      expect(text).toContain("everyone");
    }
  });

  it("keeps out of a chat message what would make a name a link", () => {
    const named = { ...ALERT, databaseName: "https://phish.invalid/login" };
    for (const format of ["discord", "slack"] as const) {
      const text = JSON.stringify(bodyOf(named, format));
      expect(text).not.toContain("https://");
      expect(text).toContain("phish.invalid");
    }
  });

  it("cuts a long name to a hundred characters in a chat message", () => {
    const named = { ...ALERT, databaseName: "x".repeat(150) };
    const { content } = bodyOf(named, "discord") as { content: string };
    expect(content).toContain(`database ${"x".repeat(100)} (`);
    expect(content).not.toContain("x".repeat(101));
  });
});

describe("the message that tries a channel", () => {
  it("says that it is a trial, in the shape of each channel, and mentions no one", () => {
    const read = (format: "discord" | "slack" | "json") => JSON.parse(alertTrialRequest(format, TIME).body) as object;
    const text = expect.stringMatching(/^Pitrus: This is a trial message\./u) as string;
    expect(read("discord")).toEqual({ content: text, allowed_mentions: { parse: [] } });
    expect(read("slack")).toEqual({ text });
    expect(read("json")).toMatchObject({ kind: "trial", time: "2026-12-19T10:00:00.000Z" });
  });
});

describe("the alerts due", () => {
  const later = (hours: number) => new Date(TIME.getTime() + hours * 3_600_000);

  it("send a failure once, then again only after six hours while it lasts", () => {
    const first = alertsDue([ALERT], {}, TIME);
    expect(first.due).toEqual([ALERT]);
    const second = alertsDue([ALERT], first.sent, later(5));
    expect(second.due).toEqual([]);
    expect(second.sent).toEqual(first.sent);
    const third = alertsDue([ALERT], second.sent, new Date(TIME.getTime() + ALERT_REPEAT));
    expect(third.due).toHaveLength(1);
  });

  it("forget a failure that is over, which alerts at once when it comes back, and never say it is over", () => {
    const first = alertsDue([ALERT], {}, TIME);
    const over = alertsDue([], first.sent, later(1));
    expect(over).toEqual({ due: [], sent: {} });
    expect(alertsDue([ALERT], over.sent, later(2)).due).toHaveLength(1);
  });

  it("send again a failure whose last alert seems to come from the future, as after a clock set back", () => {
    const first = alertsDue([ALERT], {}, later(3));
    const back = alertsDue([ALERT], first.sent, later(1));
    expect(back.due).toHaveLength(1);
    expect(back.sent).toEqual({ [alertKey(ALERT)]: later(1).toISOString() });
  });

  it("tell the same failure of two databases apart, and send one alert for a failure found twice", () => {
    const other = { ...ALERT, database: databaseId("billing") };
    expect(alertsDue([ALERT, other, ALERT], {}, TIME).due).toEqual([ALERT, other]);
  });
});
