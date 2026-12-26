import type { Data, DataFields } from "../document";
import { isFields } from "../objects";
import type { TerminalTemplate } from "../template";
import { BUTTON, CONFIRM, FACTS, PROMPT, TITLE, choose, entries, factNames, factOf, fields, known, listOf, number, text, words } from "./parts";

/** Ways to get somewhere, drawn on a map. Each has a pin halfway that says how long it takes. */
export const routeMap: TerminalTemplate = {
  template: "route_map",
  about: "Show up to 6 ways to get somewhere on a map and in a list beside it, so that the person can choose one",
  data: fields({
    title: TITLE,
    prompt: PROMPT,
    routes: listOf(fields({
      name: text("Such as Via Mai Mahiu"),
      id: text("What you want back when it is chosen. A number when left out"),
      points: {
        type: "array", minItems: 2, maxItems: 500, items: fields({ lat: number("Latitude"), lng: number("Longitude") }, ["lat", "lng"]),
        description: "The way it goes, from its start to its end",
      },
      duration: text("How long it takes, such as 2h 10m. It is shown on the map"),
      distance: text("Such as 92 km"),
      price: text("What it costs, such as KES 1,450"),
      detail: text("One line about it"),
      facts: FACTS,
    }, ["name", "points"]), 6, "The routes, the best first"),
    button: BUTTON,
    confirm: CONFIRM,
  }, ["title", "routes"]),
  document(data) {
    const given = entries(data.routes).filter((route) => words(route.name) && pointsOf(route).length > 0);
    const names = factNames(given);
    const routes = given.map((route, index) => {
      const points = pointsOf(route);
      const { lat, lng } = points[Math.floor(points.length / 2)]!;
      return known({
        id: words(route.id) ?? String(index + 1), name: route.name, points, lat, lng,
        duration: route.duration, distance: route.distance, price: route.price, detail: route.detail,
        facts: known(Object.fromEntries(names.map((name, at) => [`fact${at + 1}`, factOf(route, name)]))),
      });
    });
    return known({
      title: data.title,
      prompt: data.prompt,
      state: { routes, selected: null },
      background: {
        type: "map",
        props: { pin_label: "{{$item.duration}}", pin_detail: "{{$item.name}}" },
        // A pin and its route have one id, so choosing either is the same.
        bind: { pins: "routes", routes: "routes", selected: "selected" },
        on: { select: [{ op: "push", layer: "route" }] },
      },
      layers: [
        {
          id: "routes", kind: "rail", title: data.title, selected: "selected",
          list: { from: "routes", title: "{{$item.name}}", detail: "{{$item.detail}}", value: "{{$item.duration}}", badge: "{{$item.distance}}", on_tap: [{ op: "push", layer: "route" }] },
        },
        {
          id: "route", kind: "detail", title: "{{routes.@selected.name}}", when: { exists: "routes.@selected" },
          headline: { value: "{{routes.@selected.duration}}", kind: "time" },
          summary: "{{routes.@selected.detail}}",
          facts: [
            { name: "Distance", value: "{{routes.@selected.distance}}" },
            { name: "Price", value: "{{routes.@selected.price}}", kind: "price" },
            ...names.map((name, at) => ({ name, value: `{{routes.@selected.facts.fact${at + 1}}}` })),
          ],
          buttons: [choose(data, { style: "primary", value: "{{selected}}" })],
        },
      ],
    });
  },
};

function pointsOf(route: DataFields): Array<{ lat: Data; lng: Data }> {
  return entries(route.points).filter((point) => isFields(point) && typeof point.lat === "number" && typeof point.lng === "number").map(({ lat, lng }) => ({ lat, lng }));
}
