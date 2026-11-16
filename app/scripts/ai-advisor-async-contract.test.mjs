import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const service = await readFile(new URL("../src/services/aiAdvisor.ts", import.meta.url), "utf8");
const panel = await readFile(new URL("../src/atomic/organisms/FinanceAssistantPanel.tsx", import.meta.url), "utf8");

assert.match(service, /\/messages\/async/);
assert.match(service, /text\/event-stream/);
assert.match(service, /after_seq/);
assert.match(service, /followAdvisorRun/);
assert.match(panel, /submitAdvisorMessageAsync/);
assert.match(panel, /followAdvisorRun/);
assert.match(panel, /runStatus/);
assert.doesNotMatch(panel, /submitAdvisorMessage\(/);

console.log("Finance Assistant async/SSE contract passed.");
