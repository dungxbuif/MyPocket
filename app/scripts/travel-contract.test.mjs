// Pure Travel contract proof for WEB-TRAVEL-VISIBLE-PARITY-20261210.
//
// Loads the production travel service through Vite SSR and pins the wire
// contracts the browser flow depends on: PATCH changes send "" to clear
// context/dates, explicit null moving a scoped trip back to all wallets,
// omitted unchanged fields, the create body carrying the frozen client UUID,
// the eight native icon choices, and the owner/grouping fail-close rules.
import assert from "node:assert/strict";
import { createServer } from "vite";

const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  // The pure contract loads only internal modules; skipping the dependency
  // scan avoids a close-time race that programmatic servers can hit when
  // another config already re-optimized the shared cache.
  optimizeDeps: { noDiscovery: true },
});
try {
  const travel = await server.ssrLoadModule("/src/services/travel.ts");

  // The eight native Travel icon choices (TravelIcon.options).
  assert.deepEqual(
    travel.TRAVEL_ICON_METADATA.map((option) => option.key),
    ["airplane", "car", "beach", "mountain", "camping", "hotel", "food", "ferry"],
    "the editor offers the eight current native icons",
  );
  assert.ok(travel.TRAVEL_ICON_METADATA.every((option) => option.label && typeof option.label === "string"), "every icon has a label");

  // PATCH with an untouched drafts sends nothing but the edited key.
  const previous = {
    id: "trip-1",
    owner_id: "owner-a",
    name: "Đà Lạt",
    context: "Chuyến nghỉ dưỡng",
    wallet_id: "wallet-a",
    starts_on: "2026-12-01",
    ends_on: "2026-12-06",
    active: true,
    icon_key: "mountain",
    completed_at: null,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
  };
  const unchanged = { name: "Đà Lạt", context: "Chuyến nghỉ dưỡng", iconKey: "mountain", walletScope: "wallet-a", startsOn: "2026-12-01", endsOn: "2026-12-06" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, unchanged), {}, "an untouched draft PATCHes an empty body");

  const clearedContext = { ...unchanged, context: "" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, clearedContext), { context: "" }, "clearing the context sends the empty string, never null");

  const clearedDates = { ...unchanged, startsOn: "", endsOn: "" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, clearedDates), { starts_on: "", ends_on: "" }, "clearing dates sends empty strings");

  const clearedContextWithDateChange = { ...unchanged, context: "", endsOn: "2026-12-09" };
  assert.deepEqual(
    travel.buildTravelEventUpdateBody(previous, clearedContextWithDateChange),
    { context: "", ends_on: "2026-12-09" },
    "a clear and an edit coexist with untouched starts_on omitted",
  );

  const allWallets = { ...unchanged, walletScope: "" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, allWallets), { wallet_id: null }, "moving a scoped trip to all wallets sends wallet_id:null");

  const sameScopeDifferentText = { ...unchanged, context: " tooltip" };
  assert.deepEqual(
    travel.buildTravelEventUpdateBody(previous, sameScopeDifferentText),
    { context: " tooltip" },
    "an unchanged wallet scope stays out of the body while the context changes",
  );

  const iconEdit = { ...unchanged, iconKey: "ferry" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, iconEdit), { icon_key: "ferry" }, "an icon edit sends only the icon key");

  const iconClear = { ...unchanged, iconKey: "" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, iconClear), { icon_key: null }, "choosing the default icon clears the stored key");

  const renamed = { ...unchanged, name: "Đà Lạt mùa đông" };
  assert.deepEqual(travel.buildTravelEventUpdateBody(previous, renamed), { name: "Đà Lạt mùa đông" }, "a rename sends only the name");

  // A previous row without dates or icon: unchanged empty drafts omit them.
  const bare = { ...previous, context: null, starts_on: null, ends_on: null, icon_key: null, wallet_id: null };
  assert.deepEqual(
    travel.buildTravelEventUpdateBody(bare, { name: bare.name, context: "", iconKey: "", walletScope: "", startsOn: "", endsOn: "" }),
    {},
    "blank fields matching a blank stored row are unchanged and omitted",
  );

  // Create: the client UUID rides the body and empty optional fields are null.
  const createBody = travel.buildTravelEventCreateBody({ name: " Phúc Quốc ", context: "", iconKey: "", walletScope: "", startsOn: "", endsOn: "" }, "0b5ee12a-9d51-4b0f-9026-2ba2f0a11a66");
  assert.deepEqual(
    createBody,
    {
      id: "0b5ee12a-9d51-4b0f-9026-2ba2f0a11a66",
      name: "Phúc Quốc",
      context: null,
      starts_on: null,
      ends_on: null,
      wallet_id: null,
      icon_key: null,
    },
    "a create body carries the frozen id and null optional fields",
  );
  const scopedCreate = travel.buildTravelEventCreateBody({ name: "Huế", context: "Lễ", iconKey: "beach", walletScope: "wallet-a", startsOn: "2026-12-01", endsOn: "2026-12-06" }, "id-1");
  assert.deepEqual(
    scopedCreate,
    { id: "id-1", name: "Huế", context: "Lễ", starts_on: "2026-12-01", ends_on: "2026-12-06", wallet_id: "wallet-a", icon_key: "beach" },
    "a scoped create carries the chosen values",
  );

  // Client event ids are canonical v4 UUIDs and never reuse Math.random-shaped ids.
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const firstID = travel.newTravelEventID();
  const secondID = travel.newTravelEventID();
  assert.match(firstID, uuidPattern, "a client event id is a canonical v4 UUID");
  assert.match(secondID, uuidPattern, "every client event id is a canonical v4 UUID");
  assert.notEqual(firstID, secondID, "event ids are fresh per draft");

  // Grouping mirrors TravelEventSelectionPolicy.
  const events = [
    { ...previous, id: "active-1", active: true, completed_at: null },
    { ...previous, id: "active-2", active: true, completed_at: null },
    { ...previous, id: "ended-1", active: false, completed_at: null },
    { ...previous, id: "completed-1", active: false, completed_at: "2026-12-01T00:00:00Z" },
  ];
  const groups = travel.groupTravelEvents(events);
  assert.deepEqual(groups.active.map((row) => row.id), ["active-1", "active-2"], "multiple active trips stay truthful");
  assert.deepEqual(groups.ended.map((row) => row.id), ["ended-1"], "an inactive unfinished trip belongs to ended");
  assert.deepEqual(groups.completed.map((row) => row.id), ["completed-1"], "completion is decided by completed_at");

  // Owner fail-close: API rows carrying a foreign owner_id are dropped.
  const withForeign = [
    ...events,
    { ...previous, id: "foreign-1", owner_id: "owner-b", active: true },
  ];
  assert.deepEqual(
    travel.ownedTravelEvents(withForeign, "owner-a").map((row) => row.id),
    ["active-1", "active-2", "ended-1", "completed-1"],
    "a foreign-owner row served by the API fails closed",
  );
} finally {
  await server.close();
}
