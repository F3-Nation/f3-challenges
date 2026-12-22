import { describe, expect, it } from "vitest";
import { lastApplied, pendingTags, readJournal } from "@/scripts/pending-migrations";

const journal = {
  entries: [
    { tag: "0000_a", when: 100 },
    { tag: "0001_b", when: 200 },
    { tag: "0002_c", when: 300 },
  ],
};

describe("pendingTags", () => {
  it("returns every tag when nothing has been applied", () => {
    expect(pendingTags(journal, null)).toEqual(["0000_a", "0001_b", "0002_c"]);
  });

  it("returns only the tags newer than the last applied one", () => {
    expect(pendingTags(journal, 100)).toEqual(["0001_b", "0002_c"]);
  });

  it("returns none when the last entry is applied", () => {
    expect(pendingTags(journal, 300)).toEqual([]);
  });
});

describe("lastApplied", () => {
  // The database tests/global-setup.ts rebuilds from db/migrations.
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/f3_challenges_test";

  it("finds nothing pending on a freshly migrated database", async () => {
    const applied = await lastApplied(url);
    expect(applied).not.toBeNull();
    expect(pendingTags(readJournal(), applied)).toEqual([]);
  });
});
