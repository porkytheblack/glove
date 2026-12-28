import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { DataFields } from "../src/document";
import { drawDraft } from "../src/draft";
import { readTemplate } from "../src/template";
import { placesMap, priceComparison, productComparison, routeMap } from "../src/templates/index";
import type { AgentTerminals } from "../src/terminals";
import { lineOf, owner, yaml } from "./helpers";
import { opened, press, service, tap } from "./service";

const templates = [productComparison, priceComparison, placesMap, routeMap];

const running: AgentTerminals[] = [];
afterEach(() => { for (const terminals of running.splice(0)) terminals.stop(); });
const start = () => {
  const started = service({ templates, pictures: ["shop.example"] });
  running.push(started.terminals);
  return started;
};
const card = { ...owner, card: true };

const HEADPHONES = yaml`
  template: product_comparison
  data:
    title: Which headphones?
    products:
      - name: Quiet One
        id: Q-1
        price: KES 14,500
        image: https://shop.example/q1.jpg
        recommended: true
        facts:
          - {name: Battery, value: 30 hours}
          - {name: Weight, value: 250 g}
        source: {url: "https://shop.example/q1", name: Shop, read_at: "2026-12-26T09:00:00Z"}
      - name: Loud Two
        price: KES 9,000
        facts:
          - {name: Weight, value: 310 g}
          - {name: Cable, value: Included}
          - {name: Battery, value: 18 hours}
`;

const STAYS = yaml`
  template: places_map
  data:
    title: Where to stay in Lisbon
    search: true
    button: Reserve
    confirm: Reserve this one?
    places:
      - {id: l1, name: Alfama loft, lat: 38.711, lng: -9.131, price: €120, facts: [{name: Rating, value: "4.8"}]}
      - {name: "Baixa {{selected}}", lat: 38.715, lng: -9.142, price: €95, facts: [{name: Beds, value: "2"}]}
`;

const ROUTES = yaml`
  template: route_map
  data:
    title: How to get to Naivasha
    routes:
      - {id: escarpment, name: Via Mai Mahiu, duration: 1h 50m, distance: 90 km, points: [{lat: -1.28, lng: 36.82}, {lat: -0.98, lng: 36.58}, {lat: -0.71, lng: 36.43}]}
      - {id: highway, name: Via Limuru, duration: 2h 5m, distance: 98 km, price: "KES 360", points: [{lat: -1.28, lng: 36.82}, {lat: -1.1, lng: 36.64}, {lat: -0.71, lng: 36.43}]}
`;

describe("the templates that come with the package", () => {
  it("are templates like any other", () => {
    for (const template of templates) assert.ok("template" in readTemplate(template), template.template);
  });

  it("compare products by the same facts in the same order", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, HEADPHONES);
    const { document } = await terminals.read(terminal.id, owner);
    assert.equal(document.layout, "compare");
    assert.deepEqual(document.tabs!.map(({ label, headline, facts, images, buttons }) => [label, headline?.value, facts?.map((fact) => `${fact.name}: ${fact.value}`), images?.length ?? 0, buttons![0]!.style ?? ""]), [
      ["Quiet One", "KES 14,500", ["Battery: 30 hours", "Weight: 250 g"], 1, "primary"],
      ["Loud Two", "KES 9,000", ["Battery: 18 hours", "Weight: 310 g", "Cable: Included"], 0, ""],
    ]);
    const reply = await press(terminals, terminal, tap("quiet-one", "choose"));
    assert.deepEqual([reply.outcome, reply.terminal.answers[0]!.value], ["answered", "Q-1"]);
  });

  it("add prices up and put the lowest total first", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, yaml`
      template: price_comparison
      data:
        title: Where to buy the kettle?
        currency: KES
        offers:
          - {seller: Jumia, price: 3000, delivery: 250.5, arrives: Friday}
          - {seller: Naivas, price: 3200, delivery: 0, url: "https://shop.example/kettle"}
          - {seller: Corner shop, price: 3400}
    `);
    const { document } = await terminals.read(terminal.id, owner);
    assert.deepEqual(document.tabs!.map(({ label, headline, facts }) => [label, headline!.value!.replace(/\s/g, " "), headline!.caption, headline!.tone ?? "", (facts ?? []).map((fact) => `${fact.name}: ${fact.value}`.replace(/\s/g, " "))]), [
      ["Naivas", "KES 3,200", "with delivery", "positive", ["Price: KES 3,200", "Delivery: Free"]],
      ["Jumia", "KES 3,250.50", "with delivery", "", ["Price: KES 3,000", "Delivery: KES 250.50", "Arrives: Friday"]],
      ["Corner shop", "KES 3,400", "without delivery", "", []],
    ]);
    assert.deepEqual((await press(terminals, terminal, tap("naivas", "choose"))).terminal.answers[0]!.value, "Naivas");

    const reply = await terminals.open({ text: "template: price_comparison\ndata: {title: Kettle, currency: shillings, offers: [{seller: Jumia, price: KES 3000}]}" });
    assert.ok(!reply.ok);
    assert.deepEqual(reply.problems.map(({ at }) => at), ["data.currency", "data.offers.0.price"]);
  });

  it("show places on a map, where a pin and a row are the same choice", async () => {
    const { terminals, woken, told } = start();
    const terminal = await opened(terminals, STAYS);
    const full = await terminals.read(terminal.id, owner);
    assert.deepEqual([full.document.background!.bind, full.stack], [{ pins: "places", selected: "selected", viewport: "area" }, ["places"]]);
    assert.deepEqual((full.state!.places as DataFields[]).map(({ id, name }) => [id, name]), [["l1", "Alfama loft"], ["2", "Baixa {{selected}}"]]);

    const pinned = await press(terminals, terminal, { act: "event", event: "select", data: { id: "2" } });
    assert.deepEqual([pinned.outcome, pinned.terminal.state!.selected, pinned.terminal.stack], ["done", "2", ["places", "place"]]);
    const moved = await press(terminals, (await terminals.get(terminal.id))!, { act: "event", event: "search_area", data: { center: { lat: 38.72, lng: -9.14 }, zoom: 14 } });
    assert.equal(moved.outcome, "done", JSON.stringify(moved.problems));
    assert.deepEqual([woken.length, told.length], [0, 0]);

    const reserve = tap("place", "choose");
    assert.equal((await press(terminals, (await terminals.get(terminal.id))!, reserve)).outcome, "answered");
    const answered = await terminals.read(terminal.id, owner);
    assert.deepEqual([answered.status, answered.answers[0]!.value], ["resolved", "2"]);
  });

  it("give the same places as a card, for whoever has no map", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, STAYS);
    await press(terminals, terminal, { act: "event", event: "select", data: { id: "l1" } });
    const { document } = await terminals.read(terminal.id, card);
    const text = JSON.stringify(document);
    assert.equal(document.layers, undefined);
    assert.match(text, /Alfama loft/);
    assert.match(text, /Baixa \{\{selected\}\}/);
    assert.match(text, /"name":"Rating","value":"4.8"/);
    // The place that is chosen has no beds, and none are made up for it.
    assert.doesNotMatch(text, /"name":"Beds"/);
  });

  it("draw routes with a pin halfway that says how long each takes", async () => {
    const { terminals } = start();
    const terminal = await opened(terminals, ROUTES);
    const { state, document } = await terminals.read(terminal.id, owner);
    assert.deepEqual((state!.routes as DataFields[]).map(({ id, lat, lng, duration }) => [id, lat, lng, duration]), [["escarpment", -0.98, 36.58, "1h 50m"], ["highway", -1.1, 36.64, "2h 5m"]]);
    assert.deepEqual(document.background!.bind, { pins: "routes", routes: "routes", selected: "selected" });
    await press(terminals, terminal, { act: "event", event: "select", data: { id: "highway" } });
    const seen = (await terminals.read(terminal.id, card)).document;
    assert.match(JSON.stringify(seen), /"name":"Price","value":"KES 360"/);
    assert.equal((await press(terminals, (await terminals.get(terminal.id))!, tap("route", "choose"))).terminal.answers[0]!.value, "highway");
  });

  it("are drawn while they are being written, however far that is", () => {
    for (const source of [HEADPHONES, STAYS, ROUTES]) {
      let most = 0;
      for (let end = 0; end <= source.length; end += 7) {
        const drawn = drawDraft(source.slice(0, end), "yaml", { templates });
        most = Math.max(most, JSON.stringify(drawn ?? "").length);
      }
      assert.ok(most > 200, source.slice(0, 40));
    }
  });

  it("say what is missing, in the words of the data", async () => {
    const { terminals } = start();
    const reply = await terminals.open({ text: "template: places_map\ndata: {title: Where, places: [{name: Here, lat: north, lng: 2}, {name: There}]}" });
    assert.ok(!reply.ok);
    assert.deepEqual(reply.problems.map(({ at }) => at), ["data.places.0.lat", "data.places.1.lat", "data.places.1.lng"], reply.problems.map(lineOf).join("\n"));
  });
});

describe("the state of a template", () => {
  const picker = {
    template: "picker",
    data: { type: "object", properties: { places: { type: "array" }, first: { type: "string" } } },
    document: {
      title: "Pick one", state: { places: "{{$data.places}}", selected: "{{$data.first}}", note: "Looking at {{$data.first}}", other: "{{selected}}" },
      layers: [{ id: "all", list: { from: "places", title: "{{$item.name}}" }, buttons: [{ id: "ok", label: "OK" }] }],
    },
  };

  it("can start with what it is filled with", async () => {
    const started = service({ templates: [picker] });
    running.push(started.terminals);
    const terminal = await opened(started.terminals, "template: picker\ndata: {first: b, places: [{id: a, name: A}, {id: b, name: '{{$data.first}}'}]}");
    // Only what the data says is put in, and what it says is never read as a hole.
    assert.deepEqual(terminal.state, { places: [{ id: "a", name: "A" }, { id: "b", name: "{{$data.first}}" }], selected: "b", note: "Looking at b", other: "{{selected}}" });
    const none = await opened(started.terminals, "template: picker\ndata: {places: []}");
    assert.deepEqual(none.state, { places: [], selected: null, note: "Looking at ", other: "{{selected}}" });
  });
});
