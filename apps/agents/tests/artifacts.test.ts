import { describe, expect, it } from "vitest";
import { ARTIFACT_AUTHORING, ARTIFACT_SOURCES, readArtifactData } from "../agent/lib/knowledge/artifacts";
import { areaOf } from "../agent/lib/knowledge/boards";
import { DEFAULT_KNOWLEDGE_SCOPE } from "../agent/lib/role";

describe("artifact data sources", () => {
  // The same list is in apps/integrations (lib/pyre-agent/artifacts.test.ts,
  // from artifact-data.ts artifactSources): the two must name the same reads.
  it("are the reads the integrations app answers", () => {
    expect(Object.keys(ARTIFACT_SOURCES).sort()).toEqual(["board", "business_overview", "campaign_performance", "campaigns", "cards", "checklist_runs", "email_stats", "email_templates", "find_a_time", "goals", "guest_checkins", "guest_profile", "guest_sessions", "incidents", "inventory", "inventory_orders", "journey", "journeys", "lost_found", "message", "messages", "my_notifications", "newsletter", "newsletters", "schedule_availability", "schedule_changes", "schedule_duties", "schedule_lint", "schedule_opening_hours", "schedule_requests", "schedule_timesheet", "segments", "shift_notes", "shifts", "sops", "staff", "stripe", "suggestions", "water_log"]);
  });

  it("are all named in the authoring guide", () => {
    for (const source of Object.keys(ARTIFACT_SOURCES)) {
      expect(ARTIFACT_AUTHORING).toContain(source);
    }
  });

  it("refuses an unknown source before the network", async () => {
    const result = await readArtifactData(
      { ...DEFAULT_KNOWLEDGE_SCOPE, email: "sam@example.com" },
      { source: "propose" },
    );
    expect(result).toMatchObject({ error: expect.stringContaining("source must be one of") });
  });
});

describe("artifact ops", () => {
  it("need no page beyond Pyre Agent itself", () => {
    expect(areaOf("artifact_create")).toBe("any");
    expect(areaOf("artifact_data")).toBe("any");
  });
});
