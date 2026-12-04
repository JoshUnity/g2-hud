import { describe, expect, it } from "vitest";
import { demoHub, demoMoment, STORE_SCENES } from "../src/code/demo";
import { CodeHubSchema } from "../src/core/protocol";

/** The Code scenes of the store listing: what the store build shows (a GitHub repository, no shell), never a computer. */
const NAMES = ["store-working", "store-approval", "store-pr", "store-done"];
const TOOLS = ["EDIT", "WRITE", "DELETE", "PULL REQUEST"];

describe("the store scenes of Code", () => {
  it("are the four named ones", () => {
    expect([...STORE_SCENES].sort()).toEqual([...NAMES].sort());
  });

  it.each(NAMES)("%s passes the protocol and has one tab", (scene) => {
    const hub = demoHub(scene, 1_000_000);
    expect(CodeHubSchema.safeParse(hub).success).toBe(true);
    expect(hub.tabs).toHaveLength(1);
    expect(demoMoment(scene, 3).hub.tabs[0]!.view.project).toBe("website");
  });

  it.each(NAMES)("%s has no shell command, no local path and no local folder", (scene) => {
    const view = demoHub(scene).tabs[0]!.view;
    const everything = JSON.stringify(view);
    expect(everything).not.toMatch(/\$ |"\$|BASH|~\/|\/Users\/|\bnpm\b|\bdocker\b|\bcurl\b|\bsudo\b/);
    for (const line of view.log) expect(line).not.toMatch(/^› \$/);
  });

  it("an approval is a repository change on a work branch, never a command", () => {
    for (const scene of ["store-approval", "store-pr"]) {
      const approval = demoHub(scene).tabs[0]!.view.approval!;
      expect(TOOLS).toContain(approval.tool);
      expect(approval.cwd).toMatch(/^acme\/website@hud\/[a-z0-9-]+$/);
      expect(approval.network).toBe(true);
    }
    expect(demoHub("store-approval").tabs[0]!.view.approval!.text).toMatch(/^- .*\n\+ /m);
  });

  it("the finished task ends with the link of a pull request", () => {
    const view = demoHub("store-done").tabs[0]!.view;
    expect(view.state).toBe("done");
    expect(view.result).toMatch(/https:\/\/github\.com\/acme\/website\/pull\/\d+$/);
  });

  it("the sideload scenes are unchanged: three tabs and a shell approval", () => {
    expect(demoHub("working").tabs).toHaveLength(3);
    expect(demoHub("approval").tabs[0]!.view.approval!.tool).toBe("BASH");
  });
});
