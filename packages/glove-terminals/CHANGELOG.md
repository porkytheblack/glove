# glove-terminals

## 0.1.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.1.0

### Minor Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`443591c`](https://github.com/porkytheblack/glove/commit/443591cf135e0f416f22ee41b8dd6cace74d370e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `glove-terminals` is a new package: screens an agent describes as plain data, such as options to choose from, a form, a list or a map, which people answer with a tap in your app, in a chat app or in a browser. `mountTerminals(glove, { store, link })` lets the agent write them inside its replies or open them with a tool, and gives it the answer in a turn of its own, once, even when the answer comes days later or a process stopped in between. `createTerminalHandler({ terminals, access })` serves the links: the web page, the terminal as data, answers, live changes and files. `glove-terminals/client` reads that data from a link and says what there is to draw, for apps that draw terminals themselves. A button can call one of the agent's tools, with the person's tap as its permission, or change a record of `glove-caches`, and open terminals follow the records they show. An answer from anybody but the person the agent works for permits nothing. Four templates come with it, and `FileTerminalStore` keeps terminals in files. Together with `glove-caches` this is the successor to the display manager, which works as before and still asks for permissions. The protocol is in `docs/terminals.md`.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
