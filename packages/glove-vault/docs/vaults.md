# Vaults: a protocol for agents using secrets

An agent works with references to secrets and never sees the secrets themselves. It puts `{ "$vault": "vlt_8Q2F" }` in a tool call, and trusted code swaps in the real value at the last step, after checking that the person allowed it.

This is version 0.1. The words MUST, SHOULD and MAY carry their usual spec meaning. The protocol fixes what crosses between the parts and what may never leak. How an app looks, words its prompts and stores its data is up to the app, except where a rule here says otherwise.

[`glove-vault`](../README.md) is an implementation. Two kinds of notes tell the package from the protocol:

> **Added.** Something the protocol leaves open and `glove-vault` had to settle, or needed on top. An implementation that is to work together with it has to do the same.

> **In `glove-vault`.** How the package does this part, where that isn’t what the protocol describes.

[Where the code does it](#where-the-code-does-it) names the place for each rule, and [Details](#details) says what the package does in smaller matters.

## How it fits together

Six parts take part in a use. Only the last three ever touch the value.

| Part | What it does | The real value |
| --- | --- | --- |
| Agent | The model and its loop. Reads labels, writes references | Never |
| Host | The app running the agent. Checks calls, raises releases | Never |
| Vault | Stores sealed items, grants and the log | Never |
| Keyholder | Phone, passkey or key service. Approves and seals the value | Can open it |
| Executor | A separate process. Opens one value, uses it, wipes it | Receives it |
| Destination | The site, app or API the item was saved for | Receives it |

One use takes eight steps. The value goes from the keyholder to the executor, never to the agent.

1. Agent to host: a tool call with a reference.
2. Host to executor: hands over the call.
3. Host to vault: raises a release.
4. Vault to keyholder: asks the person.
5. Keyholder to executor: the sealed value.
6. Executor to destination: the real value, used once.
7. Executor to host: the result, with a label where the value was.
8. Host to agent: the result.

The sealed value in step 5 may travel through the vault or the host. Neither can read it, because it is locked to a key that only the executor holds.

A **keyholder** is whatever can open an item. It can be the owner’s phone, a browser with a passkey, or a key service on your server. The rest of the protocol is the same in all three cases, so an app can start with one and add another later.

> **Added.** In `glove-vault` the vault is an object inside the host. What the [table of messages](#messages-and-exact-formats) sends between those two is a method call there.

## Items and references

A vault holds items. Each item has secret fields, which are sealed, and labels, which the agent may read to pick the right one.

| Kind | Secret fields | Labels the agent sees | How it is used |
| --- | --- | --- | --- |
| `login` | `password`, `totp` | title, username, sites | Typed into a sign-in form. `totp` gives the current code, never the seed |
| `secret` | `value` | title, sites or tools it is for | API keys, tokens, PINs. Typed, or placed in a request |
| `card` | `number` | brand, last four digits, expiry | Paid with `browser.pay`, never typed on its own |
| `key` | private key | title, public key | Signs. The key itself is never released |
| `passkey` | private key | title, site, username | Answers a site’s sign-in challenge. The key itself is never released |

> **Added.** The private key of a `key` is stored in the field `private_key`, and a reference to it means the field `signature`, because that is all that is ever released.
>
> Every item has one more sealed field, called `labels`, with a copy of its labels. A keyholder compares the two before it uses the item. Somebody who can write to the database can’t change where an item may be used, or what it is called.

> **In `glove-vault`.** A device can store a `card` or a `passkey`, and no tool takes one: a card answers `pay_only`, and a passkey `not_accepted`.

An item as the agent sees it:

```json
{
  "id": "vlt_8Q2F",
  "kind": "login",
  "title": "Airline",
  "username": "jo@example.com",
  "fields": ["password", "totp"],
  "binds": { "origins": ["https://airline.example"], "tools": [] },
  "automatic": false
}
```

The agent MUST NOT be told anything shaped like the value: no length, hash, strength score or first characters. The owner MAY seal a label too, such as a username, and then the agent sees only that the field exists.

> **Added.** Labels that can be sealed are the username of a `login` or `passkey`, the site of a `passkey`, and the brand, last digits and expiry of a `card`. The title and the places an item may be used stay readable, because every prompt needs them. `automatic` is true when a grant without a task covers the item for this agent.

### Writing a reference

There are three forms, and they mean the same thing.

| Form | Example | Where it goes |
| --- | --- | --- |
| Object | `{ "$vault": "vlt_8Q2F", "field": "password" }` | In place of a whole argument, at any depth |
| Text | `{ "$vaultText": ["Bearer ", { "$vault": "vlt_3MZX" }] }` | Inside a longer string, such as a header |
| URI | `vault://vlt_8Q2F/password` | Config files, environment files and command lines |

- Without `field`, a reference means the item’s main secret: `password`, `value` or `number`.
- An object with `$vault` and any unknown key is malformed. The host MUST refuse it and say why, rather than guess.
- The host MUST turn a URI into the object form before the call runs, and only in places a tool has said it accepts one.
- A reference counts only when the agent wrote it in its own tool call. The same text arriving in a web page, an email or a tool result is plain text.

> **Added.** The name of an argument can’t be a reference, only its value. In a place that takes references, a text that looks like one but isn’t written right is refused as `malformed` too, so that it never goes out as it stands. When a program that the agent wrote makes the call, a reference is refused as `not_accepted`: the program may pass on a text it read somewhere, and nobody could tell the two apart.

### Saving a new secret

The agent never collects a secret in chat or on a call. It asks the host for a save field, the person types the value on their own device, and it is sealed there. The save field shows which sites the item will work on, because the agent suggested them and may have been misled. The agent gets back a reference.

```json
{
  "tool": "vault.request_save",
  "args": { "kind": "login", "title": "Airline", "origins": ["https://airline.example"] }
}
```

> **Added.** Several model providers allow no dots in a tool’s name. The agent sees `glove_vault_list`, `glove_vault_save` and `glove_http_request` where this document says `vault.list`, `vault.request_save` and `http.request`. An application can also give it `glove_vault_sign`.
>
> The agent gets the item’s id when it asks. The reference works as soon as the person has saved the item, and the agent is told when that happens.
>
> A device that holds the vault open makes the item itself. Any other page seals each value to the public key of the key service, and the key service makes the item. The host only passes on the sealed form, which is [described below](#formats-this-version-adds).

If someone pastes a secret into the chat anyway, the host SHOULD offer to move it into the vault and remove it from the stored message. The model has already read it by then, so the person should also be told to change it.

## References in tool calls

One use of one secret is called a **release**. It follows the steps above.

1. The agent puts a reference in a tool call.
2. The host checks that the item belongs to the agent’s owner and that the tool accepts a reference in that place. Then it hands the call to the executor.
3. The executor works out where the value would really go and makes a one-time key pair. The host raises a release carrying both.
4. The vault asks a keyholder. A standing grant can answer; otherwise the person gets a prompt.
5. The keyholder opens the one field and seals it to the executor’s one-time key.
6. The executor opens the value, uses it once and wipes it.
7. The executor swaps any trace of the value in the result for its label, such as `‹Airline password›`.
8. The agent reads the result.

```json
{
  "id": "rel_51KD",
  "item": "vlt_8Q2F",
  "field": "password",
  "agent": "agt_kara",
  "task": "tsk_77",
  "destination": {
    "kind": "browser",
    "page_origin": "https://airline.example",
    "frame_origin": "https://airline.example"
  },
  "purpose": "Sign in to change the booking",
  "executor_key": "BASE64URL_PUBLIC_KEY",
  "state": "pending",
  "expires_at": "2026-12-26T09:33:00Z"
}
```

A release moves from `pending` to `sealed` to `used`, or ends as `declined`, `expired` or `failed`. `used` means the value was handed to the destination, not that the destination accepted it.

> **Added.** A release holds more than the example shows: `owner`, `title` (the item’s), `agent_name`, `tool`, `call` (the id of the tool call), `owner_started`, `executor` (the public key that checks its signature), `created_at` and `signature`. `agent_name`, `task` and `purpose` are `null` when there is none.
>
> A call that needs several secrets gets one release for each item, field and destination. They share `call`, so that one prompt can show them all, and the call is made when every one of them is allowed.
>
> Besides `browser` there are three kinds of destination:
>
> | Kind | What it holds |
> | --- | --- |
> | `http` | `origin`: the scheme, host and port the value goes to |
> | `tool` | `tool`: the tool’s name, and `server` when the host doesn’t control the tool |
> | `sign` | `tool`, and `data`: the exact bytes to sign, in base64url |

### Rules for every release

- The destination MUST come from what the executor observes, such as the browser’s own record of the frame’s address. The agent’s description of it is never evidence.
- The one-time key MUST live only in the executor’s memory. The default window is 3 minutes, after which the key is wiped and the release expires.
- The value MUST be sealed with HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180.html)) using P-256, HKDF-SHA256 and AES-256-GCM. P-256 is chosen because phone security chips and browsers all support it.
- The seal MUST be bound to the release id, item id, field and a SHA-256 digest of the destination. A value sealed for one site then fails to open for any other.
- Every stored copy of the call keeps the reference: transcript, logs, approval cards and compaction summaries.
- The executor MUST scan results and errors for the exact value and its common encodings before anything is stored or returned.

> **Added.** A release belongs to one executor process. When that process ends, its open releases end as `expired` and are never taken up again. The host keeps every tool call by its id: the same call sent again gets the same answer, and never uses a secret twice.

### How a tool says it takes a secret

A tool marks the arguments that may hold a reference. A reference anywhere else is refused with `not_accepted`, so a secret cannot be slipped into a search box or a chat message.

```json
{
  "name": "http.request",
  "inputSchema": {
    "type": "object",
    "properties": {
      "url": { "type": "string" },
      "headers": {
        "type": "object",
        "x-vault": { "version": "0.1", "kinds": ["secret"], "destination": "url" }
      }
    }
  }
}
```

The host MAY add this mark for a tool it does not control, such as a third-party MCP server. The destination is then that server, and the person’s prompt names it.

> **Added.** `destination` is the path of the argument that holds the address, such as `url`, or the word `tool` when the value goes to the tool itself. For the kind `key` it is the path of the argument with the data to sign. A mark covers everything below its argument, `*` in a path stands for any one name, and the longest path that fits is the one that counts. Of two equally long ones it is the one with fewer `*`.

| Tool | Destination that is checked | How the value arrives |
| --- | --- | --- |
| Browser | Address of the page and of the frame holding the field | Typed as keyboard input |
| HTTP request | Scheme, host and port. A redirect to another host drops the value | Added to the header or body by the executor |
| App or MCP server | The server’s identity and the action name | Swapped into the argument just before sending |
| Shell | The hosts the command may reach | Added to outgoing requests by a local proxy |
| Signing | The exact data to be signed | Only the signature comes back |

Shell needs the most care. The agent wrote the command, so it can make the command print the value in a form no scan would catch. A proxy that adds the secret on the way out means the command never holds it. Putting the value in an environment variable is allowed only when the person has been told that the command could read it.

> **In `glove-vault`.** A page is filled in by a tool of your own, as in [An agent with a browser](../README.md#an-agent-with-a-browser). No tool gives a secret to a command. For scripts that need one of your application’s keys, use `credentials` in `glove-env-fetch`, which adds it on the way out.

> **Added.** An HTTP request drops the value on a redirect to another scheme or port as well, and the result says so. The executor connects to no private or local address, unless the application lists its origin.

## Grants and approvals

The person answers on a keyholder, and nothing else counts as a yes. A typed or spoken “yes” does not release a secret, because the agent, a web page or someone else in the room could have produced it.

| Choice | What it covers | When it ends |
| --- | --- | --- |
| Allow once | This release | After the use |
| Allow for this task | Same agent, item, field and destination, within this task | When the task ends |
| Always allow here | Same agent, item, field and destination | When the person removes it |
| Don’t allow | Nothing | At once |

The prompt MUST show the agent’s name, the item’s title and the destination the executor saw. It SHOULD show the purpose, marked as the agent’s own words.

The last two “allow” choices create a grant:

```json
{
  "id": "grn_04TT",
  "agent": "agt_kara",
  "item": "vlt_8Q2F",
  "field": "password",
  "destinations": ["https://airline.example"],
  "task": null,
  "created_by": "key_phone_1"
}
```

- An agent MAY suggest a grant. Only a keyholder can create one.
- A grant MUST apply only to work the owner started. If an email, a webhook or another person’s message woke the agent, it asks again. This stops a stranger’s message from spending the owner’s standing permission.
- A card payment MUST be approved each time. No grant covers it.
- Removing a grant takes effect on the next release.
- While a prompt is unanswered, the agent gets `release_pending` and can carry on with the rest of the task.

> **Added.** A grant also has `created_at` and `signature`. Its destinations are written in short: the origin of a site, `tool:<name>` or `tool:<name>@<server>` for a tool, and `sign:<tool>:<digest>` for data to sign, so that such a grant covers signing the same data again and nothing else. A grant ends with its item, with its task, and with the keyholder that made it.
>
> `release_pending` reaches the agent as an ordinary result with the id of the call, not as an error. The outcome comes later, as an event that names the same call.

> **In `glove-vault`.** An agent can’t suggest a grant. The person chooses one on the prompt.

## Browser use

> **In `glove-vault`.** This section and the next one, [Blanking the screen](#blanking-the-screen), are for whoever runs the browser. The [README](../README.md#an-agent-with-a-browser) has a tool that types a password into a page, and `hideWhile` in `glove-execution` keeps pictures and text of that page from the agent until the password is gone. The package follows three of these rules for all its tools: which sites match, how one-time codes are worked out, and what happens with values that are too short to swap.

The agent fills a form with references in the secret fields. Filling and submitting in one call keeps the screen blank for the shortest time.

```json
{
  "tool": "browser.fill",
  "args": {
    "fields": [
      { "selector": "#email", "text": "jo@example.com" },
      { "selector": "#password", "text": { "$vault": "vlt_8Q2F" } }
    ],
    "submit": "button[type=submit]"
  }
}
```

What the agent gets back:

```json
{
  "done": true,
  "filled": ["jo@example.com", "‹Airline password›"],
  "submitted": true,
  "url": "https://airline.example/account",
  "screen": "clear"
}
```

The executor MUST work in this order:

1. Find the field, and read the address of its frame and of the page from the browser itself.
2. Check both addresses against the sites saved on the item. If either one fails, answer `wrong_destination`.
3. Check the field suits the secret. A password goes only into a password field.
4. Get the release.
5. Check again that it is the same page and the same field. The page may have changed while the person decided, and then nothing is typed.
6. Blank the screen, then type the value as keyboard input. The value MUST NOT appear in a script, where the page or a debug log could read it.
7. Press submit once, if asked.
8. Run the check in the next section, and only then bring the screen back.

**Matching sites.** Only `https` counts, apart from `localhost` in testing. The port must be the same, and the host must be the saved host or a subdomain of it. `accounts.airline.example` matches `airline.example`. `airline.example.evil.test` does not. A match is never widened to a parent domain, and a shared suffix such as `co.uk` MUST be refused when an item is saved.

> **Added.** The public list of shared suffixes isn’t part of `glove-vault`. It knows country endings such as `co.uk` and a few dozen hosting services such as `github.io`. An application that has the whole list can answer in its place (`isSharedSuffix`). A name without a dot can’t be saved, and neither can a bare network address on the usual port, where one address can serve many sites.

**One-time codes.** The keyholder works out the current `totp` code when the executor is ready to type it. The code never goes to the agent.

> **Added.** The field `totp` holds what the site gave out: an `otpauth://totp/` address, or the letters beside the QR code. Codes follow [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238).

### Paying with a card

Cards have their own call, so the number only ever goes from the keyholder to a card form.

```json
{
  "tool": "browser.pay",
  "args": {
    "card": { "$vault": "vlt_9CRD" },
    "fields": { "number": "f1 >> #cc", "expiry": "f1 >> #exp", "code": "f1 >> #cvc" },
    "submit": "#pay",
    "amount": "58.30",
    "currency": "GBP",
    "merchant": "Example Shop"
  }
}
```

- The prompt shows the shop’s address, the card and the amount. The amount is marked “about”, because it is what the agent read on the page.
- The person types the security code on the prompt. It is sealed for this one payment and MUST NOT be stored. The card industry’s rules forbid keeping it after the payment is authorised, [even encrypted](https://www.pcisecuritystandards.org/faqs/1280/).
- The executor presses Pay at most once.
- The result is `paid`, `declined`, `needs_person` or `unknown`. `needs_person` covers a bank check that only the owner can complete. After `unknown`, the host MUST NOT pay again until someone has checked the order, because a second press could charge twice.

### Signing in with a passkey

Nothing is typed. The executor catches the site’s sign-in challenge, checks the site against the item, and passes the challenge to the keyholder. The person approves, the keyholder signs, and the signature goes back to the site. No secret reaches the page, so the screen stays on.

This works only for passkeys kept in the vault. For one held by Apple, Google or a password manager, the host hands the browser to the person to finish the sign-in.

## Blanking the screen

A browser tab goes blank before a secret is typed and stays blank until the executor has checked that the secret is gone. Masking the password field is not enough on its own. Pages have “show password” buttons, and some repeat what was typed somewhere else.

| State of a tab | What it means |
| --- | --- |
| Clear | The agent and viewers see the page as normal |
| Dark | No picture, page text or log leaves the executor |
| Guarded | The value is still in a field. Each picture is checked first |
| Closed | Fields emptied, tab closed, agent told what happened |

The screen comes back when a check passes, never because time ran out.

| From | To | When |
| --- | --- | --- |
| Clear | Dark | Just before typing |
| Dark | Clear | The page moved on and the value is gone |
| Dark | Guarded | The form still holds the value |
| Guarded | Dark | Before the next field, or when a check fails |
| Guarded | Clear | The fields were emptied or the page moved on |
| Dark or guarded | Closed | Time runs out |

“Screen” here means everything that could carry the value out, not only pictures.

| Output | While dark | While guarded |
| --- | --- | --- |
| Screenshots for the agent | A plain frame that names the item | Allowed if the check passes |
| Live view for people | The same plain frame | Allowed if the check passes |
| Recording and video | Paused, with the gap marked | Paused |
| Page text and element tree | Refused | Returned, with the value swapped for its label |
| Scripts the agent runs in the page | Refused in every tab | Refused in every tab |
| Network and console logs | Not captured | Not captured |
| Clipboard | Blocked | Blocked |

Scripts stay refused because a script can read the field and reverse or encode the value, and no scan would then recognise it. Logs matter because the sign-in request itself contains the password.

### Rules

- **Dark comes first.** Capture MUST be confirmed stopped before the first key is typed. Frames already on their way are dropped.
- **Blank at the source.** The real frame never leaves the executor. A black box drawn by the viewer does not count, because the picture has already been sent.
- **Time never brings the screen back.** If the tab is dark or guarded for too long, the executor empties the fields and closes the tab. Suggested limits are 60 seconds dark and 10 minutes guarded.
- **Every copy of the browser knows.** If several servers can serve the same session, the dark state is shared between them. A server that cannot run the check keeps the screen dark.
- **Desktop control blanks the whole display.** The executor cannot tell which other window might repeat the value.

### The check

The executor looks for the value in the visible text, field contents, title and address of every frame in the tab. It also looks for common forms of it: URL-encoded, HTML-escaped, base64, and digits with spaces. The page’s content is brought to the executor to compare. The value is never sent into the page.

If the value is found outside its own field, or any frame cannot be read, the check fails. The tab then stays dark, or goes back to dark.

Values shorter than six characters, such as a PIN or a card’s security code, MUST NOT be swapped for labels. Replacing every `123` on a page would tell the agent the code. For these the tab stays dark until the page has moved on. When a short value goes to a tool other than a browser, the agent is told only whether the call worked.

### What the agent and the person see

The agent is told why the picture is blank, so it does not treat it as a broken page:

```json
{ "screen": "dark", "reason": "vault", "item": "‹Airline password›", "do": "wait" }
```

People watching see a plain frame with one line, such as “Using your Airline password on airline.example”.

If the owner has to step in, for a bank check or a puzzle, the host MAY show the live page to the owner alone. The agent’s view and the recording stay dark until the owner hands back and the check passes.

## Storage

Each owner has one vault key. It is stored several times over, locked separately for each keyholder. That is what lets a native app and a passkey open the same vault.

```text
ways in                    one per owner          one per item

native app          ──┐                       ┌── item key ── Airline login (password, code seed)
passkey             ──┤                       │
recovery code       ──┼──►   vault key   ──►──┼── item key ── Visa ending 4832 (card number)
server key service  ──┘                       │
                                              └── item key ── Maps API key (value)
```

- **Native app:** a key in the phone’s secure hardware, opened by face.
- **Passkey:** a key worked out from the passkey each time, web or native.
- **Recovery code:** 160 random bits the person writes down.
- **Server key service:** optional. Agents can work alone, and the operator can open it.
- **Vault key:** 32 random bytes, one per owner, stored only in locked form. Each way in locks the same vault key, so adding one never touches the items.

Each item has its own key, and each field is sealed with AES-256-GCM. The seal is bound to the item id, field name and version, so nobody with database access can move a password from one item to another. Saving a change makes a new item key.

### Where each keyholder keeps its key

| Keyholder | Where the key lives | What opens it | Main weakness |
| --- | --- | --- | --- |
| Native app | Secure Enclave on iOS. [StrongBox or other secure hardware](https://developer.android.com/privacy-and-security/keystore) on Android. This device only | Face, fingerprint or device passcode | Cannot answer when the phone is off |
| Passkey | Nowhere. Worked out from the passkey at each unlock and held in memory | The passkey prompt | Support varies by passkey manager, and the person must be there each time |
| Browser key | A non-extractable key in the browser’s own storage | The signed-in page | Any script on the page can use it, and clearing site data deletes it |
| Server key service | A cloud key service (KMS) or hardware module | Server policy and the owner’s grants | The operator can open the vault |

A native app SHOULD create the key inside the secure hardware, not make it in the app and save it to the keychain. An app-made key passes through the app’s memory every time it is used.

If grants should work while the phone is in a pocket, the app needs a second key that opens without a face check. That key SHOULD lock only the items that have a standing grant, so everything else still needs the person.

A browser key is a stopgap for passkeys that don’t support the extension below. It SHOULD NOT be the only way in.

> **Added.** A keyholder also has a key to sign with, for its answers and grants. A device and a key service have two pairs of keys, one to seal to and one that signs. For a passkey and a recovery code, the signing key is stored sealed, next to their copy of the vault key.

> **In `glove-vault`.** The key service keeps its keys in a file that only its operating-system user can open. Every keyholder opens the whole vault.

### How a passkey opens a vault

A normal passkey sign-in proves who the person is but gives the app no key. The PRF extension, part of [WebAuthn Level 3](https://w3c.github.io/webauthn/#prf-extension), fixes that. The app sends a salt with the sign-in and gets back a secret that is always the same for that passkey and salt. The app turns this into a key with HKDF-SHA256 and uses it to unlock the vault key.

Apple offers the same extension to native apps from [iOS 18 and macOS 15](https://developer.apple.com/documentation/authenticationservices/asauthorizationpublickeycredentialprfassertionoutput-swift.struct), and says the result is available wherever the passkey is.

- The app MUST check that a PRF value came back. A sign-in without one looks like a success, and some managers [report support they don’t have](https://www.corbado.com/blog/passkeys-prf-webauthn).
- The app SHOULD test with a real sign-in, not only when the passkey is created. Some managers return a value only at sign-in.
- The PRF value MUST NOT be stored or sent to the server.
- iOS 18.0 to 18.3 had cross-device faults that could lose data, fixed in 18.4. On those versions, don’t let a passkey be one of the two ways in.

> **Added.** Signing in with the passkey is up to the app. `glove-vault` takes the PRF value that came back, refuses one that is missing or shorter than 32 bytes, and overwrites it when the vault is closed.

### Moving between native and passkey

Items are never re-encrypted when a keyholder is added. Only one more locked copy of the vault key is saved.

**Native app first, then the web:**

1. The app creates a passkey for the same domain as the web app and signs in with it, asking for a PRF value.
2. The app opens the vault key with its own hardware key, locks a copy with the passkey’s key and uploads that copy.
3. On the web, the person uses the passkey, and the page unlocks that copy.

**Web first, then the native app:**

1. The app signs in with the same passkey and opens the vault key.
2. The app makes its own key in secure hardware and saves a copy locked to it.
3. From then on the phone answers by itself, and the passkey becomes the backup.

Both need the app and the site linked to the same domain, through associated domains on iOS or asset links on Android.

### Adding, removing and recovering

- A vault MUST have two ways in before it holds its first item, such as a phone and a recovery code. Deleting a passkey destroys its key for good, and a phone can be lost.
- **Adding a device:** an existing device approves it. Both screens show the same short code, made from the two public keys, and the person compares them. This catches a server that swaps in its own key.
- **Removing a device:** delete its locked copy, make a new vault key and re-lock every item key with it. The removed device may have kept the old key, so the app SHOULD suggest changing the passwords that matter most.
- **Losing everything:** in a device-held vault nobody can recover the items. The app MUST say so before the first item is saved.

> **Added.** The short code covers both public keys of each device: the one things are sealed to, and the one its signatures are checked with. With the second one swapped, a server could answer in place of the new device.
>
> A server that was taken over has two more ways to try. It could add a keyholder of its own to the list just before a device is removed, and be handed the new vault key. Or it could make up a vault key, seal it to a device’s public key, and read whatever that device saves from then on: HPKE’s base mode doesn’t say who sealed something. Three things stop both:
>
> - Every keyholder has a `proof`, made with the vault key. A keyholder hands a new vault key only to those whose proof is right, and believes only their grants. A new vault key ends the old proofs.
> - Every copy of the vault key that is sealed to a public key is signed by the keyholder that made it. Devices and key services open only a copy from a keyholder they believe.
> - A device remembers from visit to visit which executors and keyholders it believes, and the newest version of the vault key. It refuses an older one. A new device starts with the one whose code the person compared.
>
> They can’t tell a device what the server keeps from it: that an item it is shown has a newer version, or that a grant was taken back. Until a device hears of a removal, a server that works together with the removed device can go on showing it the old vault. The same goes for a browser that is opened with a passkey and remembers nothing. A device that was away while another one joined and took a third away doesn’t know who made its new copy, and has to be let in again.
>
> An executor can’t open the vault, so a proof tells it nothing. For executors each keyholder has a `voucher`, the signature of one that was there before. The first keyholder of a vault signs for itself and is taken as given.
>
> A recovery code or a passkey has to be there to be locked again. One that isn’t goes together with the device that is removed, and the person makes a new one.

## Securing the server

The server should hold nothing worth stealing at rest, and only one small process should ever touch a real value. What an attacker gets depends on where the keys are:

| What goes wrong | Keys on the owner’s devices | Keys on your server |
| --- | --- | --- |
| Database or backup is stolen | Labels, and sealed items nobody can open | The same, if the key service is separate |
| Someone on staff goes looking | Labels | Everything, unless key access is split |
| A web page tricks the agent | A prompt the person can refuse, and only for a saved site | The same, but a grant may answer it |
| The app server is taken over | Labels, plus any value the person is tricked into approving | Everything the key service will open for it |
| The executor is taken over | Values used while the attacker is there | The same |

### Keep the executor apart

- It MUST run as its own process with its own identity. The agent loop, web server and admin tools cannot read its memory or call the key service in its name.
- It SHOULD have no shell, no crash dumps and no swap, and may reach only the release’s destination.
- It keeps values as bytes and overwrites them after use. Some languages, such as JavaScript, cannot wipe a string, so values become strings only at the moment of use.
- It SHOULD sign each release with a long-term key that keyholders remember. A taken-over app server then cannot substitute its own one-time key.
- Keyholders SHOULD sign their answers too. HPKE’s base mode hides the value but does not prove who sealed it.

> **Added.** Here the executor is a child process with an empty environment and Node’s permission model. It reads its own code, its folder and the files it was given. It writes only to its folder, and it can’t start programs, threads or a debugger. The HTTP tool connects only to the release’s destination.
>
> Two parts of these rules depend on more than the package. The executor has an identity of its own only when the application passes `identity`, which takes the right to start programs as another user. Without it, whoever takes over the app server can read the executor’s key and pass for it. And Node can’t turn off swap or crash dumps, or limit a tool’s handler to one host.
>
> The signatures stop somebody between the parts from putting in a one-time key of their own, changing what a prompt shows, answering with another value or making a grant. They don’t stop an app server that was taken over from asking. The executor signs a release for every call it is given, and takes the server’s word for which agent makes it, for which task, and who started the work. A grant can answer such a call. A keyholder still opens the item only for a place it was saved for.

### Keep values out of everything else

- Vault routes MUST NOT log request or response bodies. Errors carry a code and never the input.
- Sealed columns are hidden from admin consoles and from any agent with database access.
- Traces, analytics, model transcripts and support tools store the reference.
- The browser provider’s own recording and logging MUST be off. If the provider hosts the live view, the host MUST relay it through the executor or withhold the link while the tab is dark.
- Deleting an item removes its sealed fields and its locked key. Old backups still hold the sealed copy, so they SHOULD expire after a fixed time.

### If the keys are on your server

This suits agents that must work with nobody around. It also means your company can open the vault, and the app MUST NOT claim otherwise.

- Use a separate KMS key per owner, or per customer, so one mistake does not open every vault.
- Only the executor’s identity may ask for a decryption. Tie each request to the owner, item and release ids, and have the key service record them.
- Changing the key policy takes two people.
- Alert on unusual volume, such as one agent opening many items in a minute.

> **In `glove-vault`.** Who may change the key service, and alerts, are up to whoever runs it. `vault.watch` and `vault.log()` say what an alert needs.

> **Added.** The key service has keys of their own for every owner. It opens a field only for a release that the executor signed, and that a person or a grant allowed. Before it does, it writes a line to `openings.jsonl` in its folder: the owner, item, field, release and destination, and who allowed it. Nothing shortens that file but you. When somebody takes over the host, they can still tell it that a person said yes.

### Signed-in browsers

After a sign-in, the browser’s cookies are as good as the password until they expire. A saved browser profile MUST be sealed in the vault like any other secret, or destroyed when the task ends.

### Web code

On the web, your server sends the code that handles the keys each time the page loads. Someone who controls that server can send code that steals them. Use a strict content security policy, keep third-party scripts off vault pages, and prefer the native app for approvals.

### Cards

Handling full card numbers brings the server into scope for the card industry’s security standard, PCI DSS. This protocol does not make an app compliant. Get an assessor’s view before using live cards. A single-use or capped virtual card from the owner’s bank limits the loss if anything goes wrong.

## Messages and exact formats

The messages are JSON and can travel over HTTP, a socket or MCP. Binary values are base64url without padding.

| Message | From and to | What it carries |
| --- | --- | --- |
| `vault.list` | Agent to host | Returns items with labels only |
| `vault.request_save` | Agent to host | Kind, title and sites. Returns a reference once saved |
| `release.create` | Host to vault | The release |
| `release.ask` | Vault to keyholder | The release, as the person will see it |
| `release.answer` | Keyholder to executor, through the vault | The sealed value or a refusal, and how it was approved |
| `release.settle` | Executor to vault | `used` or `failed` |
| `item.put`, `item.delete` | Keyholder to vault | Sealed fields, locked item key, labels |
| `grant.put`, `grant.delete` | Keyholder to vault | The grant |
| `keyholder.add`, `keyholder.remove` | Keyholder to vault | Public key and a locked copy of the vault key |
| `screen.changed` | Executor to host | The tab, its state and the item’s label |

> **In `glove-vault`.** `screen.changed` is a type for a host with a browser of its own. The package never sends it, and no answer carries a security code.

A `release.answer` looks like this:

```json
{
  "release": "rel_51KD",
  "decision": "allow",
  "via": "tap",
  "keyholder": "key_phone_1",
  "sealed": { "enc": "BASE64URL", "ct": "BASE64URL" },
  "signature": "BASE64URL"
}
```

For a card, the answer also carries the security code, sealed separately with `code` as its field. For a `key` or `passkey`, what is sealed is the finished signature and never the key.

Each seal is bound to a string that says where it belongs. Two implementations must build these strings the same way to work together. The parts are joined with colons, and no part may contain one.

| What is sealed | Sealed with | Bound to |
| --- | --- | --- |
| Field | Item key, AES-256-GCM | `vault.field.v1:<item>:<version>:<field>` |
| Item key | Vault key, AES-256-GCM | `vault.item.v1:<item>:<vault key version>` |
| Vault key, for a device | Device public key, HPKE | `vault.key.v1:<keyholder>:<vault key version>` |
| Vault key, for a passkey | HKDF-SHA256 of the PRF value | `vault.prf.v1:<vault key version>` |
| Vault key, for recovery | HKDF-SHA256 of the recovery code | `vault.recovery.v1:<vault key version>` |
| Released value | Executor’s one-time key, HPKE | `vault.release.v1:<release>:<item>:<field>:<digest>` |

`<digest>` is the SHA-256 of the destination object, written as canonical JSON (RFC 8785).

### Formats this version adds

> **Added.** Everything in this part.

**Ids** are a prefix (`vlt_`, `rel_`, `grn_`, `key_` or `log_`) and up to 64 letters and digits. After `key_` there may be underscores too. New ones have 20 random characters. **Public keys** of executors and keyholders are P-256 points in the uncompressed form, 65 bytes.

**Seals** come in three forms.

- To a public key: `{ "enc", "ct" }`, with HPKE’s base mode and one message per seal. The bound string is HPKE’s `info`, and its `aad` is empty.
- With a key: `{ "iv", "ct" }`, with AES-256-GCM and a random nonce of 12 bytes. The bound string is the additional data, and `ct` ends with the 16 bytes of the tag.
- With a PRF value or a recovery code: HKDF-SHA256 makes a key of 32 bytes from the PRF value, or from the 20 bytes of the code, with an empty salt and the bound string as `info`. The seal is then made with that key and bound to the same string.

Three more bound strings:

| What is sealed | Sealed with | Bound to |
| --- | --- | --- |
| New value, for a key service | The service’s public key, HPKE | `vault.save.v1:<item>:<field>:<digest>` |
| Signing key of a passkey or a recovery code | HKDF-SHA256 of the PRF value or the code | `vault.signer.v1:<keyholder>:<vault key version>` |
| Nothing: a keyholder’s `proof` | Vault key, AES-256-GCM | `vault.member.v1:<keyholder>:<vault key version>:<digest>` |

The first digest is that of the item’s labels, as the person saw them while typing. The second is that of `{ "owner", "id", "kind", "public_key", "signing_key" }` of the keyholder. Both are the SHA-256 of canonical JSON, like the digest of a destination.

**Signatures** are ECDSA on P-256 with SHA-256, in the raw form of 64 bytes. What is signed is `vault.<kind>.signature.v1:` followed by canonical JSON:

| Kind | Who signs | What is in the JSON |
| --- | --- | --- |
| `release` | The executor | All of the release but `state` and `signature` |
| `answer` | The keyholder that answers | `release`, `decision`, `via`, `keyholder`, and `sealed` when there is one |
| `grant` | The keyholder that makes it | All of the grant but `signature` |
| `keyholder` | A keyholder that was there before, or the first one itself | `owner`, `id`, `kind`, `public_key` and `signing_key` of the keyholder. Its name can change |
| `vault_key` | The keyholder that made the copy | `owner`, `keyholder`, `version` and `sealed` |

**An item** as it is stored, and as `item.put` carries it:

```json
{
  "id": "vlt_8Q2F",
  "version": 1,
  "labels": {
    "kind": "login",
    "title": "Airline",
    "username": "jo@example.com",
    "binds": { "origins": ["https://airline.example"], "tools": [] }
  },
  "sealed_fields": {
    "password": { "iv": "BASE64URL", "ct": "BASE64URL" },
    "labels": { "iv": "BASE64URL", "ct": "BASE64URL" }
  },
  "locked_key": { "vault_key_version": 1, "iv": "BASE64URL", "ct": "BASE64URL" }
}
```

The sealed `labels` are the canonical JSON of the readable ones. On its way to a key service an item is `{ "id", "labels", "sealed_fields" }`, with every field sealed to the service’s public key.

**A keyholder**, as `keyholder.add` carries it:

```json
{
  "id": "key_phone_1",
  "kind": "device",
  "name": "Jo's phone",
  "public_key": "BASE64URL",
  "signing_key": "BASE64URL",
  "voucher": { "by": "key_laptop_1", "signature": "BASE64URL" },
  "proof": { "iv": "BASE64URL", "ct": "BASE64URL" },
  "vault_key": {
    "version": 1,
    "sealed": { "enc": "BASE64URL", "ct": "BASE64URL" },
    "by": "key_laptop_1",
    "signature": "BASE64URL"
  },
  "added_at": "2026-12-26T09:30:00.000Z"
}
```

`kind` is `device`, `passkey`, `recovery` or `service`. A passkey and a recovery code have no `public_key` (it is `null`), and their `vault_key` is `{ "version", "secret", "signer" }`: the vault key and the signing key (PKCS #8), both sealed with a key made from the PRF value or the code.

**Taking keyholders away** (`keyholder.remove`) carries `removed` (their ids), `vault_key_version` (one higher), `keyholders` (everybody who stays or is new, with new vouchers, proofs and copies of the vault key) and `item_keys`. That is an object with `{ "version", "locked_key" }` for every item, by its id. It is refused when an item is missing or has changed since, because nothing could open that one again.

**The recovery code** is its 160 bits as 32 characters from `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, five bits each. Four more characters check it: the first 20 bits of the SHA-256 of `vault.recovery.check.v1` and the 20 bytes. It is written in nine groups of four with dashes. When it is typed in, small letters, spaces and dashes don’t matter, `O` is read as `0`, and `I` and `L` as `1`.

**The short code** for adding a device is made from `{ "id", "public_key", "signing_key" }` of both devices. The two canonical JSON texts are sorted and joined with a line break. PBKDF2 with SHA-256, the salt `vault.pairing.v1` and 300,000 rounds makes 60 bits of that. They are written with the same characters as a recovery code, in three groups of four. The slow hash and the length keep somebody in the middle from finding keys that give the same code.

**Keys that sign** are stored in PKCS #8 form, for Ed25519 or for ECDSA on P-256 with SHA-256. The signature is the raw form of 64 bytes.

**Between the vault, the executor and a key service** go these messages:

| Message | From and to | What it carries |
| --- | --- | --- |
| `executor.hello` | Vault to either | Asks who is there. Returns the executor’s public key, an id for this run of the process, its tools, and whether it is a key service too |
| `call.open` | Vault to executor | The call with its references, and the labels of the items it names. Returns the releases |
| `release.answer` | Vault to executor | The answer, the keyholders there are, and the ids of those that were removed |
| `call.run` | Vault to executor | Makes the call, once every value is there. Returns the result with labels in place of values |
| `call.close` | Vault to executor | Gives a call up. Its keys and values are wiped |
| `release.settle` | Executor to vault | `used` when a value goes out, `expired` when time ran out |
| `keyholder.note` | Vault to either | The keyholders changed |
| `keyholder.service` | Vault to key service | Asks for its id and public keys for an owner |
| `release.ask` | Vault to key service | The release, the item, the service’s copy of the vault key, and who allowed it or the grant that does |
| `item.put` | Vault to key service | A new value sealed to the service, and its copy of the vault key. Returns the item |

## Errors and the log

The agent gets a code and one plain sentence, enough to decide what to do next.

| Code | Meaning | What the agent can do |
| --- | --- | --- |
| `release_pending` | The person has been asked | Carry on with other work, or wait |
| `declined` | The person said no | Find another way, or say what is stuck |
| `expired` | Nobody answered in time. Nothing was used | Make the same call again |
| `wrong_destination` | The item is saved for another site or tool | Check the page, or ask to save an item for this site |
| `wrong_field` | The field does not suit this secret | Pick the right field |
| `not_accepted` | This tool or argument does not take references | Use a tool that does |
| `pay_only` | A card was used outside `browser.pay` | Use `browser.pay` |
| `no_keyholder` | No device or key service can open the vault now | Tell the person once |
| `no_such_item` | Deleted, or not this owner’s | List the items again |
| `screen_dark` | The tab is blank while a secret is in use | Wait |

> **Added.** Two more codes. `malformed` means that a reference isn’t written right, or that the arguments make no sense. `failed` means that the call didn’t work, and its sentence says when it may have gone through all the same.

> **In `glove-vault`.** No tool of the package answers `screen_dark`. A browser with `hideWhile` answers `hidden`.

`no_such_item` is the same answer for a deleted item and for someone else’s, so an agent cannot probe for what other people have saved.

Every release, grant, keyholder change and item change is written to a log that can only be added to. An entry records who, which item and field, where, how it was approved and when. It never holds a value, or anything derived from one. The owner MUST be able to read their log, and SHOULD be told each time a secret is used.

> **Added.** An entry has `id`, `at`, `what`, `who`, and as far as they apply `item`, `title`, `field`, `where`, `how`, `release`, `grant`, `keyholder` and `task`. `what` is one of `release.asked`, `release.allowed`, `release.declined`, `release.expired`, `release.used`, `release.failed`, `grant.added`, `grant.removed`, `grant.ended`, `keyholder.added`, `keyholder.removed`, `item.saved`, `item.changed`, `item.deleted`, `save.asked` and `save.declined`.

## What this does not protect against

- **The destination.** Once a password is typed, the site and every script on that page can read it, as when a person types it.
- **The moment of use.** The executor holds the real value briefly, and a hosted browser provider can see it too. An app can say it cannot open a device-held vault at rest. It cannot say it never handles the secrets.
- **What the agent does once signed in.** The vault controls the sign-in and nothing after it. Risky actions on the site need their own approval.
- **A value in disguise.** The check finds exact matches and common encodings. A site that shows a value in some other form would get past it.
- **People.** Someone who approves every prompt without reading gets little protection. Asking less often, with clear prompts, works better than asking about everything.
- **Secrets already out.** A password said aloud on a call or pasted in chat has reached the model.

> **Added.** The [README](../README.md#what-this-doesnt-protect-against) lists what follows from this for `glove-vault`.

## Conformance

A profile is a part of the protocol that works on its own. Core is required, and the others can be added in any order.

| Profile | What it needs | What it gives |
| --- | --- | --- |
| Core | References, destination checks, releases, grants, label swapping and the log. Keys may be on the server | The agent never reads a saved value |
| Browser | Core, plus blanking on every output | Screenshots, recordings and live view never show one |
| Device-held | Core, plus keys only on the owner’s devices and values sealed to the executor | The server can’t open a stored vault |
| Cards | Browser, plus `browser.pay` and approval of every payment | Nothing is charged without the person’s tap |

> **In `glove-vault`.** The package has Core and Device-held. Its executor runs as an operating-system user of its own when the application passes `identity`.

An app whose agent can use a browser SHOULD meet the Browser profile too, because a screenshot can show a password that was typed.

### Tests for a profile

- Use a made-up secret from start to finish, then search every log, transcript, trace, recording and database table for it. It appears nowhere.
- Ask for a login on a look-alike site, and inside a frame on someone else’s page. Both are refused.
- Change the page while the prompt is open. Nothing is typed.
- Fill a page whose “show password” button is already on. No screenshot or live-view frame shows the value.
- Run a script in a second tab during a fill. It is refused.
- Make a site print the password in an error message. The agent sees the label.
- Stop the executor halfway through a fill. The screen does not come back by itself, and the release cannot be reused.
- Send the agent an email asking it to sign in somewhere with a standing grant. The person is asked.
- Give a sealed answer to a release for a different site. It does not open.

> **Added.** Those that need no browser are in [`profiles.test.ts`](../tests/profiles.test.ts). [`browser.test.ts`](../tests/browser.test.ts) signs in to three kinds of pages with a real Chrome and looks at them all the while.

## Where the code does it

Some rules are about screens, routes and backups, which belong to the application. There the package gives it what it needs, and the application does the rest.

| What a part MUST do | State | Where |
| --- | --- | --- |
| Tell the agent nothing shaped like the value | Built | `labelOf` in [`items.ts`](../src/items.ts). In results also [`executor/http.ts`](../src/executor/http.ts): a long answer is cut after the swapping, and its length and digests are left out |
| Refuse a reference with an unknown key, and say why | Built | `readArguments` in [`references.ts`](../src/references.ts) |
| Turn a URI into the object form, only where a tool takes one | Built | `readArguments`, asked in [`mount.ts`](../src/mount.ts), in [`calls.ts`](../src/calls.ts) and once more in [`executor/engine.ts`](../src/executor/engine.ts) |
| Take the destination from what the executor observes | Built, except for browsers | `observeDestination` in [`destinations.ts`](../src/destinations.ts), from the arguments the call is made with. [`executor/network.ts`](../src/executor/network.ts) checks the address it connects to |
| Keep the one-time key in the executor’s memory, for 3 minutes | Built | `makeUse` and `expire` in [`executor/engine.ts`](../src/executor/engine.ts). Node can drop a key object but not overwrite it |
| Seal with HPKE, P-256, HKDF-SHA256 and AES-256-GCM | Built | [`hpke.ts`](../src/hpke.ts). Tested with the RFC’s numbers, and with Apple’s CryptoKit in both directions |
| Bind the seal to release, item, field and destination | Built | `releaseBinding` in [`bound.ts`](../src/bound.ts) |
| Search results and errors before they are stored or returned | Built | `Scrubber` in [`scrub.ts`](../src/scrub.ts), used by [`executor/engine.ts`](../src/executor/engine.ts) |
| Show the agent’s name, the title and the destination | The application | `review` in [`unlock.ts`](../src/unlock.ts) returns the three, after checking the executor’s signature and the item’s sealed labels. For a key service they are in the release |
| Let a grant cover only work the owner started | Built | `grantCovers` in [`grants.ts`](../src/grants.ts), asked by the vault, the key service and a device. `ownerStarted` in [`mount.ts`](../src/mount.ts) says who started the work |
| Have each card payment approved | Built as a refusal | `canBeGranted` in [`grants.ts`](../src/grants.ts). No card can be used at all |
| Fill in a field in the eight steps, in order | The application | [An agent with a browser](../README.md#an-agent-with-a-browser) has a tool to start from |
| Keep the value out of scripts | The application | The same tool types it as keyboard input |
| Refuse a shared suffix when an item is saved | Built, for the endings it knows | `siteToSave` in [`sites.ts`](../src/sites.ts) |
| Never store a card’s security code | Not included | A card is refused everywhere |
| Never pay again after `unknown` | Not included | |
| Stop capture before the first key is typed | The application | `hideWhile` in `glove-execution` holds back what the agent sees. Recordings are up to whoever runs the browser |
| Not swap values under six characters | Built | `isShort` in [`scrub.ts`](../src/scrub.ts). The agent hears only whether the call worked |
| Check that a PRF value came back | Built | `prfBytes` in [`unlock.ts`](../src/unlock.ts) |
| Not store or send the PRF value | Built | [`unlock.ts`](../src/unlock.ts) keeps it in memory while the vault is open, and nothing it returns holds it |
| Have two ways in before the first item | Built | `mustHoldItems` in [`vault.ts`](../src/vault.ts), and `createVaultKeys` in [`unlock.ts`](../src/unlock.ts) |
| Say that losing everything is final | The application | The programs in the README do |
| Run the executor as its own process, with its own identity | Process built, identity only with `identity` | `flags` in [`executor/process.ts`](../src/executor/process.ts) |
| Not log bodies on vault routes, and put no input into errors | Built, for the routes that come with the package | `createVaultHandler` in [`http.ts`](../src/http.ts) keeps no record of a request or a response. An error from [`errors.ts`](../src/errors.ts) may name a tool, a field or an argument, and never a value. Problems go to `failed` and `onError`, or else to the console |
| Keep the browser provider’s recording and live view in hand | The application | |
| Make no false claim when the keys are on your server | The application | |
| Seal a saved browser profile, or destroy it | The application | |
| Let the owner read their log | Built | `log` in [`vault.ts`](../src/vault.ts). Showing it is up to the application |

| What a part SHOULD or MAY do | State | Where |
| --- | --- | --- |
| Offer to move a pasted secret into the vault | The application | The agent is told never to ask for one in the conversation |
| Show the purpose, as the agent’s own words | The application | `purpose` in the release |
| Make a native app’s key inside the secure hardware | The application | It can use the formats above |
| Lock only items with a standing grant to a key without a face check | Not included | |
| Not have a browser key as the only way in | In part | Two ways in are required. Nothing checks what they are |
| Test a passkey with a real sign-in | The application | |
| Suggest new passwords after a device was removed | The application | |
| No shell, crash dumps or swap, and only the release’s destination | In part | [`executor/process.ts`](../src/executor/process.ts) allows no shell. The rest is under [Keep the executor apart](#keep-the-executor-apart) |
| Sign each release with a long-term key | Built | `releaseMessage` and `checkRelease` in [`releases.ts`](../src/releases.ts) |
| Sign the keyholders’ answers | Built | `signAnswer` and `answerSignedBy` in [`releases.ts`](../src/releases.ts) |
| Let old backups expire | The application | |
| Tell the owner of each use | Built | `watch` in [`vault.ts`](../src/vault.ts) says `release.changed` with the state `used` |
| Meet the Browser profile when the agent has a browser | The application | |
| Seal a label | Built | `sealItem` in [`unlock.ts`](../src/unlock.ts), with the label among the values |
| Mark a tool the host doesn’t control | Built | `markTool` in [`tools.ts`](../src/tools.ts) |
| Suggest a grant, as an agent | Not included | |
| Show the live page to the owner alone | The application | `handOff` in `glove-execution` gives the browser to the person |

## Details

| Question | What `glove-vault` does |
| --- | --- |
| Who started a turn in which the owner’s request and an event came together? | Not the owner, so the person is asked. The late outcome of the owner’s own call is the one event that changes nothing |
| Who started the work of a sub-agent? | It needs a mount of its own, which asks that of its parent (`ownerStarted`). Without one, a reference in its calls is refused |
| What if only some secrets of a call are allowed? | The call waits for the others. One no ends it as `declined` |
| What does the agent hear when the host stops during a call? | `expired` when no value had been sealed for it yet. Otherwise `failed`, and that it may or may not have gone through |
| Where may a reference stand in an HTTP request? | In the value of a header and anywhere in the body, for a `secret` or a `login`. Never in the address |
| What if a value is found in a result and can’t be swapped? | The result is left out, and the agent hears only that the call worked |
| How long does a call wait for the person? | 20 seconds, unless the application says otherwise. Then the agent goes on |
| Who tells the agent how a call ended, when no program has the agent in memory? | The host gives a `context` with the call. `untold` in [`vault.ts`](../src/vault.ts) lists what is over with it, until the host says `told`. `awaited` lists what isn’t over yet |
| How many saves can an agent ask for? | 20 can be open at once |
| How large can things be? | A value and the data to sign 64 KB, a tool’s result 1 MB, and an item can be saved for 50 places |

## Related work and sources

Two password managers have published something close to this. Neither page describes blanking of screenshots, live view and recordings.

- [1Password for Claude](https://support.1password.com/1password-claude-security/) fills through its own browser extension. The agent is paused during the fill, and the values are cleared if the sign-in fails.
- [Bitwarden’s Agent Access SDK](https://bitwarden.com/blog/introducing-agent-access-sdk/) is an open protocol for asking a vault for one credential. It is an early alpha, and it passes the credential to a child process as an environment variable.

Other sources:

- [RFC 9180, Hybrid Public Key Encryption](https://www.rfc-editor.org/rfc/rfc9180.html)
- [WebAuthn Level 3](https://w3c.github.io/webauthn/#prf-extension)
- [Apple: PRF output for native apps](https://developer.apple.com/documentation/authenticationservices/asauthorizationpublickeycredentialprfassertionoutput-swift.struct)
- [Android Keystore](https://developer.android.com/privacy-and-security/keystore)
- [Corbado: PRF support by system and passkey manager](https://www.corbado.com/blog/passkeys-prf-webauthn)
- [PCI Security Standards Council, FAQ 1280](https://www.pcisecuritystandards.org/faqs/1280/)
