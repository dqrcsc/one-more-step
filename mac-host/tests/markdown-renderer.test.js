import { describe, expect, test } from "bun:test";
import { renderMarkdown } from "../src/workbench/ui/scripts/components/markdown.js";

describe("Mac Workbench Markdown Renderer", () => {
  test("strips YAML frontmatter cleanly and renders compact metadata chips", () => {
    const md = [
      "---",
      "type: book_source_index",
      'title: "深度思考指南"',
      'author: "张三"',
      "date: 2026-12-18",
      "tags:",
      "  - ai",
      "  - ontology",
      "---",
      "",
      "# 正文标题",
      "",
      "正文内容。",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).not.toContain("type: book_source_index");
    expect(html).not.toContain("<p>---</p>");
    expect(html).toContain("md-frontmatter");
    expect(html).toContain("张三");
    expect(html).toContain("2026-12-18");
    expect(html).toContain("#ai");
    expect(html).toContain("#ontology");
    expect(html).toContain("<h1>正文标题</h1>");
    expect(html).toContain("<p>正文内容。</p>");
  });

  test("renders H1-H6 headings, setext headings, and horizontal rules without confusion", () => {
    const md = [
      "Setext H1",
      "===",
      "",
      "Setext H2",
      "---",
      "",
      "# H1",
      "## H2",
      "### H3",
      "#### H4",
      "##### H5",
      "###### H6",
      "",
      "---",
      "***",
      "___",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<h1>Setext H1</h1>");
    expect(html).toContain("<h2>Setext H2</h2>");
    expect(html).toContain("<h1>H1</h1>");
    expect(html).toContain("<h5>H5</h5>");
    expect(html).toContain("<h6>H6</h6>");
    expect((html.match(/<hr \/>/g) || []).length).toBe(3);
  });

  test("protects inline code from emphasis/link corruption and supports multi-backtick spans", () => {
    const md = "代码 `a * b * c` 和 `**not_bold**` 和 `[not](https://x.com)` 以及 ``inline `tick` code``";
    const html = renderMarkdown(md);
    expect(html).toContain("<code>a * b * c</code>");
    expect(html).toContain("<code>**not_bold**</code>");
    expect(html).toContain("<code>[not](https://x.com)</code>");
    expect(html).toContain("<code>inline `tick` code</code>");
    expect(html).not.toContain("<em>");
    expect(html).not.toContain("<strong>");
    expect(html).not.toContain("<a ");
  });

  test("handles bold, italic, nested bold+italic, strikethrough, highlight without mangling math or snake_case", () => {
    const md = [
      "计算 2 * 3 * 4 和变量 my_snake_case_var 不应斜体。",
      "加粗 **写下来的总是少数。 ** 以及 **外层 *内层斜体* 外层** 和 ***粗斜体***。",
      "支持 __双下划线加粗__、_单词斜体_、~~删除线~~ 和 ==高亮重点==。",
    ].join("\n\n");

    const html = renderMarkdown(md);
    expect(html).toContain("2 * 3 * 4");
    expect(html).toContain("my_snake_case_var");
    expect(html).toContain("<strong>写下来的总是少数。</strong>");
    expect(html).toContain("<strong>外层 <em>内层斜体</em> 外层</strong>");
    expect(html).toContain("<strong><em>粗斜体</em></strong>");
    expect(html).toContain("<strong>双下划线加粗</strong>");
    expect(html).toContain("<em>单词斜体</em>");
    expect(html).toContain("<del>删除线</del>");
    expect(html).toContain("<mark>高亮重点</mark>");
  });

  test("never double-escapes query-string URLs and supports balanced parens & formatted link labels", () => {
    const md = [
      "微信文章：[查看 **原文** `v2`](https://mp.weixin.qq.com/s?__biz=abc&mid=123&idx=1)",
      "维基：[C语言](https://en.wikipedia.org/wiki/C_(programming_language))",
      "裸链：https://example.com/path?a=1&b=2。",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain('href="https://mp.weixin.qq.com/s?__biz=abc&amp;mid=123&amp;idx=1"');
    expect(html).not.toContain("&amp;amp;");
    expect(html).toContain("查看 <strong>原文</strong> <code>v2</code>");
    expect(html).toContain('href="https://en.wikipedia.org/wiki/C_(programming_language)"');
    expect(html).toContain('href="https://example.com/path?a=1&amp;b=2"');
  });

  test("renders GFM tables with alignment, 1-dash separators, escaped pipes, and code pipes even without preceding blank line", () => {
    const md = [
      "下面是对比表：",
      "| 层级 | 说明 | 状态 |",
      "| :--- | :---: | ---: |",
      "| `a | b` | 转义 \\| 管道 | **通过** |",
      "",
      "| 列1 | 列2 |",
      "|-|-|",
      "| 值1 | 值2 |",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<p>下面是对比表：</p>");
    expect((html.match(/<table class="md-table">/g) || []).length).toBe(2);
    expect(html).toContain('style="text-align:left"');
    expect(html).toContain('style="text-align:center"');
    expect(html).toContain('style="text-align:right"');
    expect(html).toContain("<code>a | b</code>");
    expect(html).toContain("转义 | 管道");
    expect(html).toContain("<strong>通过</strong>");
  });

  test("renders ordered lists, nested unordered/ordered lists, and GFM task lists", () => {
    const md = [
      "- **重要邮件** (`m1`)",
      "  - 建议动作：周三回复",
      "  - 子列表第二项",
      "- 第二项",
      "",
      "3. 从三开始的有序列表",
      "4. 第四项",
      "",
      "- [x] 已完成任务",
      "- [ ] 待办任务",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<ul><li><div><strong>重要邮件</strong> (<code>m1</code>)</div><ul><li>建议动作：周三回复</li><li>子列表第二项</li></ul></li><li>第二项</li></ul>");
    expect(html).toContain('<ol start="3"><li>从三开始的有序列表</li><li>第四项</li></ol>');
    expect(html).toContain('class="md-task-item"');
    expect(html).toContain('type="checkbox" disabled checked');
    expect(html).toContain("is-done");
    expect(html).toContain("待办任务");
  });

  test("renders fenced code blocks with language headers, ~~~ fences, and nested 4-backtick fences", () => {
    const md = [
      "````markdown",
      "```ts",
      "const x = 1;",
      "```",
      "````",
      "",
      "~~~python",
      "print('<script>x</script>')",
      "~~~",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain('<span class="md-code-lang">markdown</span>');
    expect(html).toContain("```ts\nconst x = 1;\n```");
    expect(html).toContain('<span class="md-code-lang">python</span>');
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  test("groups multi-line & nested blockquotes and renders GitHub/Obsidian callouts", () => {
    const md = [
      "> 第一行引用",
      "> 第二行引用",
      "> > 嵌套引用",
      "",
      "> [!TIP] 最佳实践",
      "> 保持单次解锁不重试。",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<blockquote><p>第一行引用<br />第二行引用</p>\n<blockquote><p>嵌套引用</p></blockquote></blockquote>");
    expect(html).toContain("md-callout-tip");
    expect(html).toContain("最佳实践");
    expect(html).toContain("保持单次解锁不重试。");
  });

  test("resolves relative Vault images/wikilinks via hooks and strictly blocks XSS payloads", () => {
    const md = [
      "![架构图](assets/arch.webp)",
      "参见 [[001_intro|第一章]] 与 [下一节](002.md)",
      "[evil](javascript:alert(1))",
      "![svg](data:image/svg+xml;base64,PHN2Zy8+)",
      "<img src=x onerror=alert(1)>",
    ].join("\n\n");

    const html = renderMarkdown(md, {
      resolveImageUrl: (src) => `/api/workbench/knowledge/vault/asset?doc=index.md&path=${encodeURIComponent(src)}`,
      resolveLink: (href) =>
        href.endsWith(".md") ? { attrs: `data-kn="open-vault-doc" data-path="${href}"` } : null,
      resolveWikiLink: (target, alias) => ({
        label: alias,
        attrs: `data-kn="open-vault-doc" data-path="${target}.md"`,
      }),
    });

    expect(html).toContain('src="/api/workbench/knowledge/vault/asset?doc=index.md&amp;path=assets%2Farch.webp"');
    expect(html).toContain('data-action="lightbox"');
    expect(html).toContain('<figcaption class="md-figcaption">架构图</figcaption>');
    expect(html).toContain('data-kn="open-vault-doc" data-path="001_intro.md"');
    expect(html).toContain('data-kn="open-vault-doc" data-path="002.md"');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:image/svg+xml");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});
