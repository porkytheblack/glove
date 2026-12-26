import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { markdown } from "../src/web/markdown";

const drawn = (text: string) => markdown(text).text;
const away = 'target="_blank" rel="noopener noreferrer nofollow"';

describe("markdown", () => {
  const reads: Record<string, [string, string]> = {
    "paragraphs": ["One\ntwo\n\nThree", "<p>One\ntwo</p><p>Three</p>"],
    "line breaks": ["One  \ntwo\\\nthree", "<p>One<br>two<br>three</p>"],
    "headings below the page's own": ["# One\n### Three ###\n###### Six\n#hash", "<h3>One</h3><h5>Three</h5><h6>Six</h6><p>#hash</p>"],
    "emphasis": ["**bold** and *thin* and __bold__ and _thin_ and ~~gone~~", "<p><strong>bold</strong> and <em>thin</em> and <strong>bold</strong> and <em>thin</em> and <s>gone</s></p>"],
    "emphasis inside emphasis": ["***both*** **a *b* c** *a **b***", "<p><em><strong>both</strong></em> <strong>a <em>b</em> c</strong> <em>a <strong>b</strong></em></p>"],
    "stars that mean nothing": ["2 * 3 * 4, snake_case_name, **open and ~one~", "<p>2 * 3 * 4, snake_case_name, **open and ~one~</p>"],
    "code": ["`a <b>` and ``x ` y`` and `open", "<p><code>a &lt;b&gt;</code> and <code>x ` y</code> and `open</p>"],
    "code blocks": ["```ts\nconst a = \"<b>\";\n\n**no**\n```\nafter", "<pre><code>const a = &quot;&lt;b&gt;&quot;;\n\n**no**</code></pre><p>after</p>"],
    "a code block without an end": ["~~~\nx", "<pre><code>x</code></pre>"],
    "lists": ["- one\n- two\n  more\n- three", "<ul><li>one</li><li>two\nmore</li><li>three</li></ul>"],
    "lists in lists": ["1. one\n   - a\n   - b\n2. two", "<ol><li>one<ul><li>a</li><li>b</li></ul></li><li>two</li></ol>"],
    "numbers that start later": ["3. three\n4. four", '<ol start="3"><li>three</li><li>four</li></ol>'],
    "items with room between them": ["- one\n\n- two", "<ul><li><p>one</p></li><li><p>two</p></li></ul>"],
    "a list right after a line": ["Take:\n- one\n- two", "<p>Take:</p><ul><li>one</li><li>two</li></ul>"],
    "a year at the start of a line": ["It was in\n1984. A cold day", "<p>It was in\n1984. A cold day</p>"],
    "quotes": ["> one\n> **two**\nlazy\n\nafter", "<blockquote><p>one\n<strong>two</strong>\nlazy</p></blockquote><p>after</p>"],
    "rules": ["a\n\n---\n* * *", "<p>a</p><hr><hr>"],
    "tables": ["| Bus | Price |\n|:--|--:|\n| 6:30 | **1,450** |\n| a \\| b |", '<div class="table"><table><thead><tr><th>Bus</th><th class="end">Price</th></tr></thead><tbody><tr><td>6:30</td><td class="end"><strong>1,450</strong></td></tr><tr><td>a | b</td><td class="end"></td></tr></tbody></table></div>'],
    "escapes": ["\\*not\\* \\<b\\> \\a", "<p>*not* &lt;b&gt; \\a</p>"],
  };
  for (const [name, [text, expected]] of Object.entries(reads)) it(`reads ${name}`, () => { assert.equal(drawn(text), expected); });

  it("opens only https links, and says where each of them goes", () => {
    assert.equal(drawn("[Times](https://www.kq.com/times?a=1&b=2)"), `<p><a href="https://www.kq.com/times?a=1&amp;b=2" ${away}>Times <span class="site">kq.com</span></a></p>`);
    assert.equal(drawn("See https://kq.com/times."), `<p>See <a href="https://kq.com/times" ${away}>https://kq.com/times</a>.</p>`);
    assert.equal(drawn("<https://kq.com>"), `<p><a href="https://kq.com/" ${away}>https://kq.com</a></p>`);
    for (const address of ["javascript:alert(1)", "http://kq.com", "data:text/html,x", "/here", "https://a:b@kq.com", " java\nscript:x"]) assert.ok(!drawn(`[Times](${address})`).includes("<a"), address);
    // Words that name another site than the one it goes to.
    assert.match(drawn("[paypal.com](https://pal.com)"), /<span class="site">pal\.com<\/span>/);
    assert.match(drawn("[https://bank.example](https://evil.example/bank.example)"), /<span class="site">evil\.example<\/span>/);
    assert.equal((drawn("[a [b](https://b.example) https://c.example](https://d.example)").match(/<a /g) ?? []).length, 1);
  });

  it("draws no picture and no HTML", () => {
    assert.equal(drawn("![A map](https://evil.example/x.png?note=secret)"), "<p>A map</p>");
    assert.equal(drawn('<img src=x onerror="alert(1)"> <script>x</script>'), "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &lt;script&gt;x&lt;/script&gt;</p>");
    const hostile = [
      '[x](https://a.example/"onmouseover="alert(1))', "[x](<https://a.example/' onclick='x>)", "`</code><script>`", "**<b>**", "| <script> | a |\n|--|--|\n| <i> | b |",
      "```</pre><script>\n</code><script>\n```", "# <script>", "> <script>", "- <script>", "[<script>](https://a.example)", "<https://a.example/<script>>",
    ];
    for (const text of hostile) {
      const tags = [...drawn(text).matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)];
      for (const [whole, name, rest] of tags) {
        assert.match(name!, /^(p|a|span|code|pre|strong|em|div|table|thead|tbody|tr|th|td|h3|blockquote|ul|li)$/, `${text}: ${whole}`);
        assert.ok(!/\son\w+\s*=/i.test(rest!.replace(/"[^"]*"/g, '""')), `${text}: ${whole}`);
      }
    }
  });

  it("is quick however strange the text is", () => {
    const size = 60_000;
    const strange = ["*", "_", "`", "[", "![", "](", "> ", "- ", "**a ", "*a _b ", "`` ` ", "[a](", "[a](https://", "https://a ", "\\", "|", "1. ", "  - ", "~~", "***a***", "<https://", "a|b\n", "\n> - "].map((one) => one.repeat(Math.ceil(size / one.length)));
    for (const text of strange) {
      const start = performance.now();
      drawn(text);
      const took = performance.now() - start;
      assert.ok(took < 1_500, `${JSON.stringify(text.slice(0, 12))} took ${Math.round(took)} ms`);
    }
  });
});
