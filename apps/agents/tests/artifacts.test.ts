import { describe, expect, it } from "vitest";
import { ARTIFACT_SOURCES, ARTIFACT_WRITES, readArtifactData } from "../agent/lib/knowledge/artifacts";
import { areaOf } from "../agent/lib/knowledge/boards";
import { ARTIFACT_SKILL } from "../agent/lib/prompts/artifacts";
import { DEFAULT_KNOWLEDGE_SCOPE } from "../agent/lib/role";
import artifactsSkill from "../agent/skills/artifacts";

describe("artifact data sources", () => {
  // The same list is in apps/integrations (lib/pyre-agent/artifacts.test.ts,
  // from artifact-data.ts artifactSources): the two must name the same reads.
  it("are the reads the integrations app answers", () => {
    expect(Object.keys(ARTIFACT_SOURCES).sort()).toEqual(["board", "business_overview", "campaign_performance", "campaigns", "cards", "checklist_runs", "email_stats", "email_templates", "find_a_time", "goals", "guest_checkins", "guest_profile", "guest_sessions", "incidents", "inventory", "inventory_orders", "journey", "journeys", "lost_found", "message", "messages", "my_notifications", "newsletter", "newsletters", "schedule_availability", "schedule_changes", "schedule_duties", "schedule_lint", "schedule_opening_hours", "schedule_requests", "schedule_timesheet", "segments", "shift_notes", "shifts", "sops", "staff", "stripe", "suggestions", "water_log"]);
  });

  it("are all named in the skill, and so is every change a page may make", () => {
    for (const name of [...Object.keys(ARTIFACT_SOURCES), ...Object.keys(ARTIFACT_WRITES)]) {
      expect(ARTIFACT_SKILL).toContain(`- \`${name}\`: `);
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

describe("the artifacts skill", () => {
  // As eve calls it, with the auth the channel stamped (agent/channels/eve.ts).
  const resolveFor = (attributes: Record<string, string>) => {
    const handler = artifactsSkill.events["turn.started"] as unknown as (
      event: unknown,
      ctx: unknown,
    ) => { description: string; markdown: string } | null;
    const auth = { authenticator: "test", principalId: "p", principalType: "service", attributes };
    return handler({}, { session: { auth: { current: auth, initiator: auth } } });
  };

  it("is Pyre Agent's, and no other role is offered it", () => {
    expect(resolveFor({ agent: "knowledge", scope: "{}" })?.markdown).toBe(ARTIFACT_SKILL);
    expect(resolveFor({ agent: "suggester" })).toBeNull();
    expect(resolveFor({})).toBeNull();
  });
});
