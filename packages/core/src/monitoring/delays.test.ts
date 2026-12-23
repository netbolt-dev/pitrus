import { describe, expect, it } from "vitest";

import { SILENT_AFTER, UPLOAD_LAG_WARNING_SECONDS } from "./watch.js";
import {
  AGENT_DELAYS,
  delayVariables,
  type DelaySettings,
  formatDelay,
  INTERFACE_DELAYS,
  parseDelay,
  readDelays,
  standardDelays,
} from "./delays.js";

describe("the monitoring's delays", () => {
  it("keep the production values when nothing sets them", () => {
    expect(readDelays(AGENT_DELAYS, {})).toEqual({
      delays: {
        stateEvery: 60_000,
        currentSegmentEvery: 60_000,
        indexPartEvery: 60_000,
        failureAlertAfter: 300_000,
        startupGrace: 600_000,
        uploadLagWarning: 900_000,
      },
      problems: [],
    });
    expect(readDelays(INTERFACE_DELAYS, { PITRUS_DELAY_MONITOR_ROUND: " " }).delays).toEqual({
      roundEvery: 60_000,
      silentAfter: SILENT_AFTER,
      uploadLagWarning: UPLOAD_LAG_WARNING_SECONDS * 1000,
    });
    expect(standardDelays(AGENT_DELAYS).uploadLagWarning).toBe(UPLOAD_LAG_WARNING_SECONDS * 1000);
  });

  it("read the durations a trial sets, within their bounds", () => {
    const read = readDelays(AGENT_DELAYS, {
      PITRUS_DELAY_STATE_EVERY: "10s",
      PITRUS_DELAY_FAILURE_ALERT: "1m",
      PITRUS_DELAY_STARTUP_GRACE: "90000ms",
      PITRUS_DELAY_UPLOAD_LAG: "2m",
      PITRUS_DELAY_CURRENT_SEGMENT: "10s",
      PITRUS_DELAY_INDEX_PART: "15s",
    });
    expect(read).toEqual({
      delays: {
        stateEvery: 10_000,
        currentSegmentEvery: 10_000,
        indexPartEvery: 15_000,
        failureAlertAfter: 60_000,
        startupGrace: 90_000,
        uploadLagWarning: 120_000,
      },
      problems: [],
    });
  });

  it("refuse a value out of its bounds or not a duration, naming the bounds and never the value", () => {
    const read = readDelays(INTERFACE_DELAYS, {
      PITRUS_DELAY_MONITOR_ROUND: "5m",
      PITRUS_DELAY_AGENT_SILENT: "soon-73915",
    });
    expect(read.delays).toEqual(standardDelays(INTERFACE_DELAYS));
    expect(read.problems).toEqual([
      "PITRUS_DELAY_MONITOR_ROUND is a duration from 10s to 1m, such as 1m.",
      "PITRUS_DELAY_AGENT_SILENT is a duration from 2m to 1h, such as 15m.",
    ]);
    expect(read.problems.join("")).not.toContain("73915");
    expect(readDelays(AGENT_DELAYS, { PITRUS_DELAY_FAILURE_ALERT: "0s" }).problems).toHaveLength(1);
  });

  it("hold each delay within its bounds, the bounds included, and refuse a millisecond beyond", () => {
    const bounds = (settings: DelaySettings): string[][] =>
      Object.values(settings).map(({ variable, min, max }) => [variable, formatDelay(min), formatDelay(max)]);
    expect(bounds(AGENT_DELAYS)).toEqual([
      ["PITRUS_DELAY_STATE_EVERY", "5s", "1m"],
      ["PITRUS_DELAY_CURRENT_SEGMENT", "5s", "1m"],
      ["PITRUS_DELAY_INDEX_PART", "5s", "1m"],
      ["PITRUS_DELAY_FAILURE_ALERT", "30s", "1h"],
      ["PITRUS_DELAY_STARTUP_GRACE", "30s", "1h"],
      ["PITRUS_DELAY_UPLOAD_LAG", "1m", "1d"],
    ]);
    expect(bounds(INTERFACE_DELAYS)).toEqual([
      ["PITRUS_DELAY_MONITOR_ROUND", "10s", "1m"],
      ["PITRUS_DELAY_AGENT_SILENT", "2m", "1h"],
      ["PITRUS_DELAY_UPLOAD_LAG", "1m", "1d"],
    ]);
    for (const settings of [AGENT_DELAYS, INTERFACE_DELAYS] as readonly DelaySettings[]) {
      for (const { variable, min, max } of Object.values(settings)) {
        const read = (value: number) => readDelays(settings, { [variable]: `${String(value)}ms` }).problems;
        expect([read(min), read(max), read(min - 1), read(max + 1)].map((problems) => problems.length)).toEqual([
          0, 0, 1, 1,
        ]);
      }
    }
  });

  it("keep the agent's state more frequent than the interface's shortest silence", () => {
    expect(AGENT_DELAYS.stateEvery.max + INTERFACE_DELAYS.roundEvery.max).toBeLessThanOrEqual(
      INTERFACE_DELAYS.silentAfter.min,
    );
    for (const setting of [...Object.values(AGENT_DELAYS), ...Object.values(INTERFACE_DELAYS)]) {
      expect(setting.min).toBeLessThanOrEqual(setting.standard);
      expect(setting.standard).toBeLessThanOrEqual(setting.max);
    }
  });

  it("write only what differs from production, in a form they read back", () => {
    expect(delayVariables(AGENT_DELAYS, standardDelays(AGENT_DELAYS))).toEqual([]);
    const written = delayVariables(AGENT_DELAYS, { uploadLagWarning: 120_000, stateEvery: 10_000 });
    expect(written).toEqual([
      { name: "PITRUS_DELAY_STATE_EVERY", value: "10s" },
      { name: "PITRUS_DELAY_UPLOAD_LAG", value: "2m" },
    ]);
    const environment = Object.fromEntries(written.map((variable) => [variable.name, String(variable.value)]));
    expect(readDelays(AGENT_DELAYS, environment).delays).toEqual({
      ...standardDelays(AGENT_DELAYS),
      uploadLagWarning: 120_000,
      stateEvery: 10_000,
    });
    expect(() => delayVariables(AGENT_DELAYS, { stateEvery: 1000 })).toThrow("from 5s to 1m");
  });

  it("write and read durations in the agent's form", () => {
    expect([formatDelay(90_000), formatDelay(3_600_000), formatDelay(86_400_000), formatDelay(1500)]).toEqual([
      "90s",
      "1h",
      "1d",
      "1500ms",
    ]);
    expect([parseDelay("15m"), parseDelay("2h"), parseDelay("15"), parseDelay("-1m"), parseDelay("0s")]).toEqual([
      900_000,
      7_200_000,
      undefined,
      undefined,
      undefined,
    ]);
    expect(() => formatDelay(0)).toThrow();
  });
});
