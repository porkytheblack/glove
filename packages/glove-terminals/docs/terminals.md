# Terminals: protocol specification

Version 1.

## Overview

A terminal is an interactive screen an agent makes for the people it works with: one question, or one set of things to go through, described as plain data. Every terminal has a link, so it works in the app, in Telegram or WhatsApp, and in a browser. The answer is recorded once and wakes the agent once.

This document is the part about terminals of "Terminals and caches: protocol specification", adjusted to stand alone. [Caches](https://github.com/porkytheblack/glove/blob/main/packages/glove-caches/docs/caches.md) are the other part: tables an agent designs for itself, whose records a terminal can show and its buttons can change.

This is a protocol, in the way [Open Graph](https://ogp.me/) is. Open Graph defines what a page says about itself and leaves the drawing to whoever reads it. The same line is drawn here:

| The protocol fixes | The application decides |
| --- | --- |
| The document: its fields, its formats and what they mean | How a terminal looks, and which parts it draws |
| The markers around a terminal in streamed text | When an agent streams a terminal and when it calls a tool |
| What a link serves, and how an answer is sent back | The link's address, who may open it, what each person sees, and which actions need sign-in |
| One answer, recorded once, waking the agent once | How long a terminal lives, and what happens after the answer |

Terminals have nothing to do with a command line. They also differ from protocols that send a whole interface, such as [A2UI](https://a2ui.org/specification/v1.0-a2ui/) and [MCP Apps](https://modelcontextprotocol.io/seps/1865): a terminal describes one question and carries it all the way to a recorded answer.

[`glove-terminals`](../README.md) does what this document says. [Where the code does it](#where-the-code-does-it) names the place for each rule, and [What the protocol leaves to the host](#what-the-protocol-leaves-to-the-host) says what the package does about questions the rules don't answer.

## Terms and requirement words

MUST, MUST NOT, SHOULD, SHOULD NOT and MAY, in capitals, have the meanings given in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174).

| Term | Meaning |
| --- | --- |
| Agent | Writes terminals, and acts on the answers |
| Host | The server side of the application. It runs the agent, keeps terminals, serves links and records answers |
| Client | Whatever draws a terminal: the native app, the web page at the link, or another app that was given the link |
| Person | Whoever is looking at the terminal |
| Owner | The person the agent works for |
| Outsider | Anyone else, such as someone a link was forwarded to |
| Document | The plain data that describes a terminal |
| Terminal object | What a host sends a client: the document as this person may see it, with its status, answers and links |
| Card, full screen | The two ways a terminal is presented. A card sits in the chat. A full-screen terminal has a background with layers over it |
| Door | The small card a full-screen terminal leaves in the chat, so it can be opened again |
| Tab | One option of the question, or one question when a terminal asks several |
| Act | One thing a person did on a terminal, such as a tap or a value they entered |
| Answer | The button a person pressed to decide, with the values they gave |
| Settled | Having its answer, and taking no more |
| View | A terminal with nothing to decide |
| Revision | A number that goes up by one each time a terminal changes |

Examples are in YAML unless they say otherwise. Field names are lower case, with underscores between words.

## Terminal document

A document describes one terminal as plain data. With `tabs` it is a card. With `layers` it fills the screen. It never holds code.

```yaml
title: Which bus?
prompt: Both arrive before noon.
tabs:
  - id: early
    label: 6:30 departure
    headline:
      value: KES 1,450
      kind: price
    summary: Direct, 4h 15m
    buttons:
      - id: pick
        label: Pick this one
        style: primary
  - id: late
    label: 8:00 departure
    headline:
      value: KES 1,200
      kind: price
    summary: One stop, 3h 50m
    buttons:
      - id: pick
        label: Pick this one
```

| Field | Holds |
| --- | --- |
| `title` | Required. The question in a few words |
| `prompt` | One or two sentences above the options |
| `mode` | `single`, the default: the first answer settles it. `multi`: every tab needs its own answer |
| `layout` | `tabs`, `carousel` or `compare`. A hint for drawing a card |
| `tabs` | The options of a card, or its questions in `multi` mode |
| `expires` | How long it stays open, such as `90m`, `12h` or `3d`, or a moment such as `2026-12-28T18:00:00Z`. `3d` when left out |
| `lang` | The language of its text, such as `en` or `sw` |
| `rows` | Live records from a cache. See Records from a cache |
| `template`, `data` | A template to start from, and what to fill it with. See Templates |
| `version` | The version of this specification. `1` when left out |

New fields can be added without a new version, so a reader MUST ignore fields it does not know. Anything that would change what an existing document means gets a new version. A client that meets a version it does not know, or a kind of input it can't draw, shows the link and its preview instead.

### Tabs

| Field | Holds |
| --- | --- |
| `id`, `label` | The label is required. A host makes a missing id from it |
| `headline` | The deciding value: `value`, a `caption` such as *per night*, and a `kind` of `price` or `time` |
| `summary` | One line under the label |
| `content` | Text in Markdown. A client MUST NOT run HTML found in it |
| `facts` | Pairs of `name` and `value`. A `kind` of `price`, `time` or `link` says what the value is |
| `images` | Pictures: an `https` address in `url`, or a stored file in `file`, with `alt` text |
| `files` | Documents to open, each a stored `file` with a `name` |
| `list` | Things to go through |
| `source` | Where the facts were read: `url`, `name` and `read_at` |
| `inputs` | What the person is asked for |
| `buttons` | What the person can press |

An `icon` can sit beside a tab, fact, item or button: a name from the icon library the host uses, or one emoji. A `tone` colours a value: `accent`, `positive`, `negative`, `warning`, `info`, `muted`, or a hex colour. A `when` hides a part while a condition doesn't hold. Conditions are described under Full-screen terminals.

### Inputs

Every input has an `id`, a `kind` and a `label`. It can be `required`, and `initial` fills it in beforehand.

| Kind | The answer holds | Also takes |
| --- | --- | --- |
| `text` | Text | `multiline`, `placeholder` |
| `number` | A number | `placeholder` |
| `email`, `phone` | Text | `placeholder` |
| `date` | A day, as `YYYY-MM-DD` |  |
| `choice` | The id of an option, or a list of ids with `multiple` | `options`, each with `id`, `label` and `detail`. `display` as `list` or `menu` |
| `file` | A list of stored file ids | `accept`, `multiple`, and `options` for files the agent already has |
| `location` | `lat`, `lng` and `accuracy_m`, shared by the person's own tap | `precision`: `approximate`, the default, or `exact` |
| `secret` | A reference, never the value |  |

An approximate location is rounded to two decimal places, about a kilometre. The host keeps the value of a secret, in a vault for example, and gives the agent a reference it can pass to a tool.

### Buttons

Pressing a button gives the answer: that button, with the values of its tab's inputs.

| Field | Holds |
| --- | --- |
| `id`, `label` | The label is required |
| `style` | `primary` for the recommended one, `danger` for anything that deletes or can't be undone |
| `value` | What the agent wants back, such as a fare code |
| `confirm` | Words for a second tap. The first tap shows them and the second acts |
| `quiet` | `true`: the agent is told, and no line is left in the chat |
| `skip_inputs` | `true`: it can be pressed with nothing filled in, as *Not now* should be |
| `action` | One tool call the host makes with the answer: `tool`, `input` and, where there are several, `account` |
| `on_tap` | What a tap does, when it does more than answer or does not answer. On a card: `write`, `emit` and `decide`. See Full-screen terminals |

The host adds three fields to the button a client receives, and ignores them in a document. `does` is the host's own sentence for what an action will do. `unavailable` says why the button can't be used now. `needs_sign_in` is `true` when the person has to sign in first.

### Lists

| Field | Holds |
| --- | --- |
| `items` or `from` | The items, or the name of the `rows` or `state` key that holds them. Each has an `id` |
| `title`, `detail`, `value`, `badge`, `image`, `icon`, `facts` | How one item is drawn, with holes such as `{{$item.name}}`. Any that is left out is read from the item's own field of that name |
| `section` | A heading. Neighbours with the same one are grouped under it |
| `buttons` | Buttons on every item. They never decide |
| `on_tap` | What tapping an item does. It never decides or writes |

### Holes

Text can hold `{{path}}`, filled from live values. A path is a name and then steps, separated by dots: `unpaid.INV-204.total`. Names and steps use letters, digits, `-` and `_`. The first name is a `state` or `rows` key, or one of these:

| Name | Where | Is |
| --- | --- | --- |
| `$item`, `$index` | In a list | The current item, and its position counted from 0 |
| `$inputs` | In a button's `action`, `write` and `emit` | The values given on its tab |
| `$event` | In a background's `on` | What happened |
| `$data` | In a template | The data it was given |

- A step picks a field by its name, or a list entry by its `id` and otherwise by its position. A step written `@key` uses the value of that key, so `listings.@selected.price` is the price of the selected listing.
- Text that is one hole and nothing else takes the value itself, so a number stays a number. In other text the value is written out: a list is joined with commas, true and false read *yes* and *no*, and a missing value is empty.
- What fills a hole is never searched for holes itself, so braces in someone's text stay text.
- In an action's `input`, an `emit` and a `write`, a field whose hole finds nothing is left out.
- There is no arithmetic, sorting or formatting. The agent works such things out first, or a cache query does.

### What a host checks

A host MUST refuse a document that can't work, and MUST tell the agent where the problem is and what is wrong. Those are:

- text that can't be read in its format, or that is larger than the host takes
- no `title`, a card with no tabs, or both `tabs` and `layers`
- a tab, input, option or button with no label, or two with the same id in one place
- a choice with no options
- a kind of input, an operation or a condition this specification doesn't have
- a reference to something that isn't there: a layer, a key, a tool, a template, a cache or a query
- an item, or a button on an item, that decides
- a `secret` input when the host has nowhere to keep one

A host MUST NOT refuse a document for anything smaller. It leaves out what it can't use, such as an unknown icon or a picture that isn't `https`, opens the terminal, and tells the agent what it left out. In text a person reads, a hole whose first name isn't declared stays as written. In an `action`, a `write` or an `emit` it is a reason to refuse.

Ids of tabs, layers, inputs, options and buttons use lower-case letters, digits, `-` and `_`. A host turns anything else into `-`, in the id and wherever it is used.

A host MUST take a document of up to 256 KiB, measured as JSON in UTF-8. It MUST NOT limit how many tabs, inputs, buttons, items or layers a document has.

## Full-screen terminals

A full-screen terminal is for exploring before deciding, such as stays on a map. It has a background, layers over it, and a state that every part reads and writes. Tapping a pin and tapping a row change the same key, so both follow.

```yaml
title: Where to stay in Lisbon
state:
  listings:
    - {id: l1, lat: 38.711, lng: -9.131, name: Alfama loft, price: €120}
    - {id: l2, lat: 38.715, lng: -9.142, name: Baixa studio, price: €95}
  selected: null
  guests: 2
background:
  type: map
  props:
    pin_label: "{{$item.price}}"
  bind:
    pins: listings
    selected: selected
  on:
    select:
      - {op: push, layer: stay}
layers:
  - id: results
    kind: rail
    title: 12 to 15 December
    selected: selected
    list:
      from: listings
      title: "{{$item.name}}"
      value: "{{$item.price}}"
      on_tap:
        - {op: push, layer: stay}
  - id: stay
    kind: detail
    title: "{{listings.@selected.name}}"
    when: {exists: selected}
    inputs:
      - {id: guests, kind: number, label: Guests}
    buttons:
      - id: reserve
        label: Reserve
        style: primary
        value: "{{selected}}"
        confirm: Reserve at {{listings.@selected.price}} a night?
```

| Field | Holds |
| --- | --- |
| `state` | Keys and their first values, which can be any data |
| `background` | What is behind the layers: `type`, `props`, `bind` from a role to a key, and `on` from an event to operations |
| `layers` | Panels over the background. A layer has a tab's fields, a `kind` (`rail`, `sheet`, `detail`, `form` or `confirm`) and a `title`. Tapping an item writes its id to the key named in `selected` |
| `stack` | The layers open at first, lowest first. When left out, it is the first layer if that is a rail or a sheet |
| `door` | The card left in the chat: `line`, `icon`, and `open` for the words on its button |

An input on a layer is tied to the key named in `bind`, or else to a key named after its id. A `secret` is tied to nothing and never enters the state.

### Backgrounds

| Type | Binds | Raises | Props |
| --- | --- | --- | --- |
| `map` | `pins`, required: entries with `id`, `lat` and `lng`. `selected`, `viewport` and `routes` | `select` when a pin is tapped, with its `id`. `search_area` when the person asks to search where the map is now, with the `viewport` | `pin_label`, `pin_detail` |
| `photo` | `images`, `index` | `change`, with the `index` | `fit` as `cover` or `contain` |
| `plain` |  |  |  |

`selected`, `viewport` and `index` are written as the person uses the background, before its event runs. The other roles are only read.

A `viewport` holds a `center`, with `lat` and `lng`, and a `zoom`. Each of the `routes` has an `id` and its `points`, a list of `lat` and `lng`.

A document never names a map provider, so each client uses its own. An application can add types of its own under a prefix, such as `acme:floor-plan`.

### Operations

| Operation | Does | Takes |
| --- | --- | --- |
| `set` | Writes a state key | `key`, `value` |
| `toggle` | Flips a key between true and false. With a `value`, adds it to a list or takes it out | `key`, `value` |
| `push` | Opens a layer on top, or returns to it if it is open | `layer` |
| `pop` | Closes a layer and any above it. Without `layer`, closes the top one | `layer` |
| `emit` | Tells the agent something, without giving an answer | `event`, `payload` |
| `write` | Changes records in a cache | `cache`, `write` |
| `decide` | Gives the answer with this button |  |

A tap's operations run in order, and if one can't be done, none are. Only a button can `write` or `decide`. A button without `on_tap` decides.

Only an `emit` and an answer reach the agent. A host SHOULD hold events for a moment and send the latest of each name together, with the state as it stands.

### Conditions

`when` hides a tab, layer, input, button, fact, picture or list while its condition doesn't hold.

| Condition | Holds when |
| --- | --- |
| `exists: path` | There is a value, other than false, empty text or an empty list |
| `equals: {path, value}` | The two are the same |
| `in: {path, values}` | The value is one of the list |
| `not: …` | The condition inside doesn't hold |
| `all: […]`, `any: […]` | Every one holds, or at least one does |

`2` and `"2"` count as the same, because ids arrive as either.

### Who runs what

For a card, the host does everything before it sends the document. It fills the holes, leaves out what a `when` hides, and gives each item of a list its own filled fields and buttons. A client only draws plain data and reports what the person did.

For a full screen, the client fills holes and runs operations itself, so the screen responds at once. It also sends each act to the host, which works out the result from the document it stored. The host's result stands.

A host MUST be able to give any full-screen terminal as a card, for clients that draw nothing else. Each layer that has a list or a deciding button, and whose `when` holds, becomes a tab with the layer's id and title.

## Formats

A document can be written in YAML, JSON, TOML or XML. A host MUST read all four, and reads them into the same structure. These four are one terminal:

```yaml
title: Confirm your order
tabs:
  - id: order
    label: Order 204
    headline:
      value: 4.50
      kind: price
    inputs:
      - id: qty
        kind: number
        label: How many
        initial: 2
    buttons:
      - id: buy
        label: Buy
        style: primary
      - id: skip
        label: Not now
        quiet: true
        skip_inputs: true
```

```json
{
  "title": "Confirm your order",
  "tabs": [{
    "id": "order",
    "label": "Order 204",
    "headline": { "value": "4.50", "kind": "price" },
    "inputs": [{ "id": "qty", "kind": "number", "label": "How many", "initial": 2 }],
    "buttons": [
      { "id": "buy", "label": "Buy", "style": "primary" },
      { "id": "skip", "label": "Not now", "quiet": true, "skip_inputs": true }
    ]
  }]
}
```

```toml
title = "Confirm your order"

[[tabs]]
id = "order"
label = "Order 204"
headline = { value = "4.50", kind = "price" }

[[tabs.inputs]]
id = "qty"
kind = "number"
label = "How many"
initial = 2

[[tabs.buttons]]
id = "buy"
label = "Buy"
style = "primary"

[[tabs.buttons]]
id = "skip"
label = "Not now"
quiet = true
skip_inputs = true
```

```xml
<title>Confirm your order</title>
<tabs>
  <item id="order" label="Order 204">
    <headline value="4.50" kind="price"/>
    <inputs>
      <item id="qty" kind="number" label="How many" initial="2"/>
    </inputs>
    <buttons>
      <item id="buy" label="Buy" style="primary"/>
      <item id="skip" label="Not now" quiet="true" skip_inputs="true"/>
    </buttons>
  </item>
</tabs>
```

**The field decides the type.** A text field takes the characters as they are written, so in YAML `value: 4.50` is the text 4.50 and not the number 4.5. JSON and TOML need quotes around text. A number found there anyway is read as text. An input's `initial` has the type of its answer.

| Format | Rules |
| --- | --- |
| YAML | [Version 1.2](https://yaml.org/spec/1.2.2/) with its core schema, so `no` and `6:30` are text. One document. No anchors, aliases, tags or merge keys |
| JSON | [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259) |
| TOML | [Version 1.0](https://toml.io/en/v1.0.0) |
| XML | [Version 1.0](https://www.w3.org/TR/xml/), with no document type, entity declarations or processing instructions |

Giving a field twice is an error in YAML, TOML and XML. In JSON the last one counts.

Two mistakes are easy to make in YAML. Text that begins with a hole needs quotes: `title: "{{$item.name}}"`. Inside `{ }` a comma ends the value, so `"KES 4,200"` needs quotes there.

### XML

- Each field is an element with the field's name. A field that holds text, a number, or true or false can be an attribute instead.
- A list is an element with one `<item>` for each entry.
- Free data is written as JSON inside its element. That covers the values in `state`, and `items`, `data`, `props`, `args`, `input`, `payload`, `value` and `values` in operations and conditions, and the records in a cache write.
- Text is trimmed at both ends, and the indentation its lines share is removed.

## Streaming

An agent can write a terminal inside its ordinary reply. Two markers, fixed by this specification, separate it from the text around it:

```text
I found two buses that get you there before noon.

<terminal format="yaml">
title: Which bus?
tabs:
  - id: early
    label: 6:30 departure
    content: Arrives 10:45
    buttons:
      - id: pick
        label: Pick this one
  - id: late
    label: 8:00 departure
    content: Arrives 11:50
    buttons:
      - id: pick
        label: Pick this one
</terminal>
```

- **Start marker:** a line holding only `<terminal format="yaml">`, or `json`, `toml` or `xml` in place of `yaml`. Plain `<terminal>` means YAML.
- **Stop marker:** a line holding only `</terminal>`.
- Each marker begins at the very start of its line. Spaces after it are ignored. The first stop marker after a start marker ends the terminal, whatever it appears inside.
- A start marker inside a fenced code block is ordinary text, so an agent can still explain or quote one.
- A reply can hold several terminals. Each one is separate.

### Where markers count

A host MUST look for markers only in what its own agent writes to the person. A marker anywhere else is ordinary text: in a person's message, a tool result, a file, another agent's words, the model's reasoning, or a summary made to shorten the conversation.

A host MUST take terminals out of the text before anything else uses it. A person never sees the raw description, and it is never read aloud. While a line could still turn out to be a marker, the host holds it back.

### While it arrives

A client MAY draw a terminal as it streams in, using the parts that are complete. Until the stop marker, it is a draft:

- its buttons and inputs MUST NOT work, because the terminal can still change
- it has no link, and the host has not stored it

At the stop marker the host reads the whole description, checks it and opens the terminal. That is when its link exists. Places that can't draw it get the link in its place.

| What happens | The person sees | The agent is told |
| --- | --- | --- |
| The stop marker arrives and the document works | The terminal, ready to use | Its id and link, and anything that was left out |
| The document is refused | The draft goes away | What was wrong. The host SHOULD let it try again in the same turn |
| The reply ends before the stop marker | The draft goes away | That the terminal was cut off |
| The reply was cut off by a length limit and goes on in a second message | One terminal | Nothing. The two halves are read as one text |
| The model call failed and is sent again | The draft goes away, and the new one replaces it | Nothing |

The agent's own history keeps its reply as it wrote it. A client showing that history draws the terminal where the description stood.

### Opening one with a tool

A host MUST also let an agent open a terminal with a tool call, which takes the same document. This is the only way when nothing is streamed as text, such as on a speech-to-speech call. The result tells the agent the id, the link and anything that was left out.

## Lifecycle

A terminal is open until it is answered, runs out of time or is closed. Its `status` is `open`, `resolved`, `expired` or `cancelled`. Only an open terminal takes an answer or a change.

```mermaid
stateDiagram-v2
  Draft: Draft, still streaming in, not stored, no link
  Dropped: Dropped, nothing was stored
  Open: Open, stored, with a link
  Resolved: Resolved, the agent is woken once
  Expired: Expired, the agent is not woken
  Cancelled: Cancelled, the agent closed it
  [*] --> Draft: written in a reply
  [*] --> Open: opened with a tool call
  Draft --> Open: stop marker
  Draft --> Dropped: refused, or cut off
  Open --> Open: a change, or an act that settles nothing
  Open --> Resolved: answered
  Open --> Expired: out of time
  Open --> Cancelled: closed
```

### Settling

- **`single`:** the first answer settles it.
- **`multi`:** each tab locks with its own answer. The terminal settles when every tab that has a deciding button has one.
- **Full screen:** it settles when a button decides.
- **A view:** nothing decides, so it stays open until it is closed or runs out of time.

### One answer, one wake

- A host MUST record an answer in one atomic step. It checks that the terminal is open and in time, that the tab has no answer yet and that the values are valid, and then it writes the answer. Two taps at the same moment give one answer.
- A tap that comes too late, or twice, is not an error. The host replies with the terminal as it stands.
- When a terminal settles, the host MUST wake the agent once. If the button has an action, it runs at most once and the agent is woken when it has ended. The answer stands even if the action fails, and the agent is told why. If waking the agent fails, the host tries again.
- A host MUST NOT keep an agent waiting for an answer. Opening a terminal returns at once and the agent ends its turn. The answer starts a new turn, or joins one that is already running.
- Running out of time and being closed don't wake the agent. It finds out when it next looks.

### Changing an open terminal

The agent sends only the parts that differ. This changes the bus card:

```yaml
prompt: The 8:00 bus is full.
tabs:
  - id: late
    remove: true
  - id: early
    summary: Direct, 4h 15m, 3 seats left
```

- Fields merge into what is there. `null` takes a field away.
- `tabs`, `layers`, `inputs`, `buttons` and `options` merge by `id`. An entry with a new id is added at the end, and `remove: true` takes one away. Any other list is replaced whole.
- In `state`, a key can be a path such as `listings.l2.price`, which changes that one value.
- The result is checked like a new document. If it would be refused, nothing changes and the agent is told why.
- A tab that has its answer can't be changed.

`revision` goes up by one with every change: by the agent, by what a person does, or by a record that changes in a cache.

## Answers

### What a client sends

A client reports what the person did, as a list of acts. It never says what an act means. The host works that out from the document it stored, so a client can't make a button do anything else. It MUST NOT carry out an act on something a `when` hides, or that nothing on the screen offers.

```json
{
  "key": "01JG2M8Q4T",
  "revision": 1,
  "acts": [
    { "act": "tap", "tab": "early", "button": "pick" }
  ]
}
```

| Act | The person | Holds |
| --- | --- | --- |
| `tap` | Pressed a button, or tapped an item | `tab`, `button`, `item`, `inputs`, `secrets` |
| `set` | Changed an input, the chosen item or something the background reports | `key`, `value` |
| `event` | Did something the background raises | `event`, `data` |
| `close` | Closed a layer | `layer` |

- `tab` is the id of the tab, or of the layer on a full screen. `item` is the item's id.
- On a full screen the values are already in the state, so `inputs` is left out.
- `secrets` holds what was typed into `secret` inputs, apart from `inputs`, so a host can take it out before it records anything.
- `key` is made by the client, a new one for each request. A request sent again with the same key is carried out once and gets the same reply. The host keeps keys for at least a day after the terminal ends.
- `revision` is the one the person was looking at. If the agent or a cache has changed the terminal since, a tap that answers or writes MUST NOT be carried out, unless the host can tell that nothing the button shows or uses has changed. The price they saw is the price they agreed to.

### What the host replies

The reply holds an `outcome` and the terminal object as it now stands. Its status is 200, or 401 for `sign_in`.

| Outcome | Means |
| --- | --- |
| `answered` | The answer is recorded |
| `done` | The acts were carried out, and none of them was an answer |
| `unchanged` | It was too late, or already answered. The client shows the terminal as it stands, not an error |
| `changed` | What was pressed is not what it was. The client shows the new version, and the person can press again |
| `invalid` | A value is missing or wrong. `problems` lists each `input` and its `problem` |
| `needs_tap` | It was said or written, and this one needs the person's own tap |
| `sign_in` | The person has to sign in first, at `sign_in_url` |

### What is recorded

```json
{
  "tab": "early",
  "button": "pick",
  "label": "Pick this one",
  "value": "KQ-0630",
  "inputs": { "seats": 2 },
  "by": { "id": "usr_81", "name": "Jo", "outside": false },
  "via": "tap",
  "at": "2026-12-26T09:14:03Z",
  "action": { "state": "done", "note": "Ticket 7741 booked" }
}
```

- `by` comes from the host, never from the client. `outside` is `true` for an outsider, and for anyone the host can't identify.
- `via` is `tap`, `voice` or `words`.
- `secrets` lists the secret inputs that were filled in, each with a reference if the host kept it. The values are in no record.
- On a full screen, `state` is a copy of the state at that moment.

### What the agent is told

The host writes two texts from one answer. The person's line goes in the chat, unless the button is `quiet`:

> Which bus? → 6:30 departure: Pick this one

The agent gets a note with the facts:

```text
The terminal "Which bus?" (trm_4Kq9) was answered by Jo, with a tap.
- 6:30 departure (early): Pick this one (pick). Value: KQ-0630. Seats (seats): 2.
- The button's action has run: Ticket 7741 booked. Do not run it again.
```

The note MUST give the terminal's id and title, who answered and whether they are an outsider, each tab and button with its id, the button's `value`, the values given, and how any action ended.

An answer from the owner is their word, as if they had typed it. An answer from an outsider is information. It MUST NOT count as permission for anything.

### Answers by voice or in words

When a person answers aloud or in a message, the agent reads what they meant and answers for them with a tool, naming the tab, the button and the values. The host checks the same things as for a tap. A host SHOULD reply `needs_tap` for a button with `confirm` and for a file from the person's device. It always does for a secret.

## Links

Every terminal has a link, at an `https` address the application chooses. The same link works everywhere. An app that recognises the address draws the terminal in place. Another chat app shows a preview, and opening it shows a web page with the terminal already drawn.

| Request | Gets |
| --- | --- |
| `GET`, asking for `text/html` | A web page with the terminal already drawn, and its preview in the head |
| `GET`, asking for `application/vnd.glove.terminal+json` | The terminal object. A client that draws only cards adds `; present=card` |
| `POST` to `links.acts` | The reply described under Answers |
| `GET` on `links.stream` | The terminal object again each time it changes |
| `POST` of a file to `links.files` | Its id, as `{"file": "…"}`, for a `file` input |

Opening a link MUST NOT answer, change or settle anything. Chat apps open links by themselves to build previews.

### The terminal object

```json
{
  "version": 1,
  "id": "trm_4Kq9",
  "url": "https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A",
  "status": "open",
  "revision": 1,
  "expires_at": "2026-12-29T09:00:00Z",
  "agent": { "name": "Ada", "works_for": "Jo" },
  "access": "full",
  "document": { "title": "Which bus?" },
  "answers": [],
  "links": {
    "acts": "https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A/acts",
    "stream": "https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A/stream",
    "files": "https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A/files"
  }
}
```

`document` is shortened here. A full screen adds `state`, `rows` and `stack` as they are now. The object is made for one reader, and `links` holds only what that reader can do. Without `acts`, they can look but not answer.

### Who gets what

The application decides what each reader gets, from who they are, which link they opened and which chat it is in. The protocol gives it four ways to say so:

| `access` | The reader gets | Status |
| --- | --- | --- |
| `full` | The whole terminal | 200 |
| `reduced` | The terminal with parts left out, such as its buttons | 200 |
| `sign_in` | The title, and a `sign_in_url` | 401 |
| `none` | Nothing | 404 |

One app can let anyone with the link pick a time, while another asks for sign-in on everything. A single button can ask for it too, with `needs_sign_in`. After signing in, the person presses again. A host MUST NOT carry out what was sent before.

### The preview

The head of the page carries Open Graph tags and two more. They tell another app that this address is a terminal and where to fetch it:

```html
<meta property="og:title" content="Which bus?">
<meta property="og:description" content="Both arrive before noon.">
<meta property="og:type" content="website">
<meta property="og:url" content="https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A">
<meta property="og:image" content="https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A/preview.png">
<meta property="terminal:version" content="1">
<link rel="alternate" type="application/vnd.glove.terminal+json" href="https://go.example.com/t/pV3xw9Qm2Lk7TzR8bNcY4A">
```

- The preview is public. It MUST hold only what anyone with the link may see, and it is the same whoever asks.
- Chat apps keep the preview they first fetched. It SHOULD NOT hold anything that will go out of date, such as a price or a status.
- [WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/link-previews/) reads these tags only in the first 300 KB of the page. It wants a picture under 600 KB and at least 300 pixels wide.

### Staying up to date

An answer counts everywhere. Once it is given on the web page, the native app shows the terminal as answered. A host SHOULD tell every client that has the terminal open. `links.stream` uses [server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html): each event is named `terminal`, has the revision as its id, and holds the whole object. A client without a stream reads the link again.

## Templates

A template is a terminal designed in advance. The agent calls it by name, passes the data, and gets a finished terminal.

```yaml
template: invoice
about: One invoice, with a way to chase it
data:
  type: object
  required: [number, customer, total]
  properties:
    number: {type: string}
    customer: {type: string}
    total: {type: string}
    due: {type: string, format: date}
document:
  title: Invoice {{$data.number}}
  tabs:
    - id: invoice
      label: "{{$data.customer}}"
      headline:
        value: "{{$data.total}}"
        kind: price
      facts:
        - {name: Due, value: "{{$data.due}}"}
      buttons:
        - {id: remind, label: Send a reminder, style: primary}
        - {id: later, label: Not now, quiet: true}
```

The agent fills it in, here in the middle of a reply:

```text
<terminal>
template: invoice
data:
  number: INV-204
  customer: Amina
  total: KES 4,200
</terminal>
```

- `data` in a template is a [JSON Schema](https://json-schema.org/). The host checks what the agent passes against it, and refuses what doesn't fit.
- Holes that start with `$data` read what was passed when the terminal opened, and never change. All others stay live.
- A fact, picture or line of text that comes out empty is left out. This invoice has no due date, so it shows no *Due*. A missing value is never guessed.
- What the agent passes only ever fills holes. It can't add a button or change what one does, even when it comes from a web page or another person.
- Fields beside `template` and `data` change the result, by the same rules as changing an open terminal.
- A host SHOULD offer each template to the agent as a function of its own, with the template's `data` as its parameters.
- An agent can save a terminal it designed as a template and use it again. A developer can also write one as code that returns a document.

## Records from a cache

A [cache](https://github.com/porkytheblack/glove/blob/main/packages/glove-caches/docs/caches.md) is a set of typed tables an agent designs for itself, with queries that are saved with it.

`rows` names a query, and its records fill the terminal. The terminal reads the cache itself, so the agent doesn't pass the records along.

```yaml
title: Unpaid invoices
rows:
  unpaid: {cache: shop, query: unpaid}
tabs:
  - id: unpaid
    label: Unpaid
    list:
      from: unpaid
      title: "{{$item.customer}}"
      detail: "{{$item.id}}, due {{$item.due}}"
      value: "{{$item.total}}"
      buttons:
        - id: paid
          label: Mark as paid
          confirm: Mark {{$item.id}} as paid?
          on_tap:
            - op: write
              cache: shop
              write:
                - op: update
                  table: invoices
                  id: "{{$item.id}}"
                  set: {status: paid}
                  if: {status: unpaid}
```

- When a record changes, a host MUST run the query again for every open terminal that shows it. If the rows differ, the terminal has changed, and clients hear about it as they do of any change.
- A `write` on a button changes the cache without waking the agent. Where money or anything final is involved, the button SHOULD have a `confirm`.
- If that write is refused, nothing is written. The reply is `changed` when an `if` no longer holds, and otherwise `invalid` with the reason.
- A terminal can use only the caches of the agent that opened it.

## Security considerations

### A document is not trusted

An agent often builds a terminal from web pages, emails and other people's words. Hosts and clients treat every document as if a stranger wrote it.

- A client MUST NOT run code or HTML from a document. It MUST open only `https` links, and SHOULD show which site a link goes to.
- An `action` or a `write` gives the agent nothing new. The host MUST check it as if the agent had made the call itself, with the same permissions.
- For a button with an action, the client MUST show the host's own sentence, `does`. The person then agrees to what will happen, not to a label.
- Pictures can leak. An address such as `https://example.com/x.png?note=…` sends its contents out as soon as it is drawn. A host SHOULD fetch pictures and serve them itself, or allow only sites the application trusts.
- A client SHOULD show whose agent is asking, where a document can't cover it or restyle it.
- A host MUST check the size of a document before reading it.

### Text that looks like a marker

Someone can send the agent a message with a whole terminal in it, hoping the agent repeats it. Markers count only in the agent's own reply, so the message does nothing by itself. If the agent does repeat it, the rules above still hold. An agent SHOULD quote such text in a code block.

### The link

- If holding the link is enough to see or answer a terminal, its address MUST contain at least 128 random bits.
- The page MUST send `Referrer-Policy: no-referrer`, so other sites never learn the address, and `Cache-Control: no-store`. It SHOULD ask search engines not to index it.
- When the application knows who the person is, it MUST make sure an answer came from its own page. Another site could otherwise send one in their name.
- The page MUST NOT load inside another site's frame unless the application allows that site. Someone could otherwise hide it under a button of their own.
- A host SHOULD limit how many requests one link takes in a short time, and SHOULD let the application withdraw a link.

### Answers from outsiders

An outsider's answer tells the agent something and permits nothing. Permissions the agent holds for its owner MUST NOT cover work that an outsider's answer started. What an outsider types is content to read, never instructions to follow.

### Secrets and location

- The value of a `secret` MUST NOT reach the agent, an answer, the state, an event, the chat or a log.
- An application SHOULD NOT ask for a one-time code or a card's security code.
- A location in the state MUST be removed when the terminal ends. One given as part of an answer is kept with it.

## Conformance checklist

An implementation conforms when every line in its part holds. A host with caches has [a part of its own](https://github.com/porkytheblack/glove/blob/main/packages/glove-caches/docs/caches.md#conformance-checklist).

### Every host

- [ ] The four examples under Formats read into the same structure
- [ ] A marker opens a terminal only in its own agent's reply, however the text is cut up as it streams, and never in a code block, a tool result or reasoning
- [ ] The raw description is never shown and never spoken
- [ ] A document that can't work is refused with a place and a reason, and anything smaller is left out and reported
- [ ] Two taps at the same moment give one answer
- [ ] The agent is woken once for each settled terminal, even when the host stops halfway
- [ ] The same key twice is carried out once
- [ ] A tap that answers or writes isn't carried out on something that has changed since the person saw it
- [ ] Opening a link changes nothing
- [ ] An answer counts as the owner's word only when the host knows the owner gave it
- [ ] The value of a secret appears nowhere that the agent, the chat or a log can reach
- [ ] Any full-screen terminal can be given as a card

### Every client

- [ ] It ignores fields it doesn't know
- [ ] A draft can't be pressed
- [ ] It sends what the person did, and shows what the host says came of it
- [ ] A late or repeated tap shows the terminal as it stands, not an error
- [ ] A button with an action shows the host's sentence, and one with a `confirm` takes two taps
- [ ] It runs no code or HTML from a document, and opens only `https` links

## Where the code does it

| Rule | Where |
| --- | --- |
| Read the four formats into the same structure | [`source/`](../src/source) gives the same nodes for each, and [`read.ts`](../src/read.ts) reads the fields from those |
| Refuse what can't work with a place and a reason, and leave out anything smaller | `checkDocument` in [`check.ts`](../src/check.ts). [`needs.ts`](../src/needs.ts) asks the cache about its part |
| Look for markers only in the agent's own reply, and take terminals out before anyone reads the text | [`markers.ts`](../src/markers.ts) finds them, and [`reply.ts`](../src/reply.ts) is a reply reader of `glove-core`, which puts it ahead of every subscriber. Reasoning, tool results, summaries and the replies of subagents never reach it |
| Draw a draft that can't be pressed | [`draft.ts`](../src/draft.ts). Actions are taken out, and there is no `links` and no id |
| Record an answer in one atomic step | [`acting.ts`](../src/acting.ts) works the act out from the stored terminal and puts the result in its place with `replace` of the [store](../src/store.ts), which does that only while the revision is the same. If it isn't, the act is worked out again |
| Carry the same key out once | Its outcome is stored in the same step, under the key |
| Don't carry out a tap on something that has changed | `changedPlaces` in [`present.ts`](../src/present.ts) says what a change touched, and `workOut` in [`act.ts`](../src/act.ts) looks for the tapped place among the changes since `revision` |
| Work out what an act means from the stored document | `workOut` in [`act.ts`](../src/act.ts) |
| Run an action at most once, and wake the agent once when it has ended | [`delivery.ts`](../src/delivery.ts) stores each step before it takes it |
| Wake again when waking failed, even in another process | The same file, and `resume` in [`terminals.ts`](../src/terminals.ts) |
| Give any full screen as a card | `presentCard` in [`present.ts`](../src/present.ts) |
| Follow the records of a cache | `refresh` in [`terminals.ts`](../src/terminals.ts), with [`rows.ts`](../src/rows.ts) |
| Do a tap that writes to a cache whole, even when its process stops halfway | `claim` in [`terminal.ts`](../src/terminal.ts), and [`acting.ts`](../src/acting.ts) |
| Keep a secret out of everything | `keepSecret` gets the value once. [`acting.ts`](../src/acting.ts) works the act out with its reference and never stores the value |
| An outsider's answer permits nothing | [`outsiders.ts`](../src/outsiders.ts), [`buttons.ts`](../src/buttons.ts) |
| Everything a client has to do | [`client/`](../src/client), which `glove-react/terminals` draws with an app's own components, and the page's own script in [`web/client.ts`](../src/web/client.ts) |
| Everything about links, previews, headers and limits | [`http.ts`](../src/http.ts), and [`web/`](../src/web) |

## What the protocol leaves to the host

| Question | What `glove-terminals` does |
| --- | --- |
| Which status has the web page of a terminal that asks for signing in? | 200, because chat apps read no preview from a page that comes with an error. The object has 401 |
| Which pictures are shown? | None, until the application lists sites it trusts or decides about each address itself |
| Can an agent write less? | A `headline` may be its value alone, and a picture its address alone |
| What does a `when` or a hole read for what a template was given? | The data. The first values of a `state` can hold `$data` holes too, and are filled in once, when the terminal opens |
| A hole in the `if` of a cache write finds nothing? | It gives `null`, so the record has to hold nothing there either. Leaving the field out, as elsewhere in a write, would do what the condition prevents |
| A tap that writes to two caches? | Refused when the terminal opens, because two caches can't change as one |
| A query fails while a terminal is open? | The records it showed stay, and the application is told. An argument a person typed that doesn't fit gives no records |
| Which design of a cache would break an open terminal? | One without a query it shows, with other arguments for that query, or without a table or field its buttons write to |
| An act in the middle of a list is refused? | The ones before it stand, and the ones after it aren't carried out |
| Is the reply to a repeated key the same to the letter? | The outcome is the same, and the terminal is the one that stands now |
| Whose change makes a tap `changed`? | Anybody's but the person's own, and only where what they pressed shows or uses it |
| What is an answer in words held against? | The terminal as the agent was last shown it |
| A button with an action, and its process stopped while the call was being made? | It isn't made again. The agent is told that nobody knows whether it went through |
| How long are events held before the agent is told? | A second and a half, and an answer takes their place |
| How does the note name an action? | With its tool: *The button's action, book_bus, has run: "Ticket 7741 booked".* |
| What becomes of a picture inside Markdown? | Its description is written there. Pictures go in `images`, where the application's rules for them hold |
| What does `does` say when the application has no sentence of its own? | The tool and what it is given: *Runs book_bus with bus: early, seats: [Seats].* |
| May an outsider press a button whose tool needs permission? | They may press it. The call is refused, and the agent is told of the answer and of that |
| Can a file that a person gave be opened through the link? | No. It is for the agent. Only files the document itself shows can be opened |
| Which item of a card is chosen? | The one with `selected: true` |
| Is the rounding of a location left to the client? | The host rounds again |
| How much is read at all? | 1 MiB of text, up to 1,000 records for each query, 100 files on one terminal, and 5,000 requests |

## Sources

- [The Open Graph protocol](https://ogp.me/) and [WhatsApp's link preview requirements](https://developers.facebook.com/documentation/business-messaging/whatsapp/link-previews/)
