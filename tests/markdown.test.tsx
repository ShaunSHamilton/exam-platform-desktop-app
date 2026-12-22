import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QuestionMarkdown } from "../frontend/exam/questions/markdown";
import { Choices, Matching } from "../frontend/exam/questions/selection";
import { Gaps } from "../frontend/exam/questions/text";

test("renders the practice exam's lunch schedule as a GFM table", () => {
  const schedule = `| Time | Which animals eat? |
|---|---|
| ten o'clock | (1) |
| twelve o'clock | (2) |
| two o'clock | (3) |
| three o'clock | (4) |`;
  const html = renderToStaticMarkup(<QuestionMarkdown>{schedule}</QuestionMarkdown>);
  expect(html).toContain("<table>");
  expect(html).toContain("<th>Which animals eat?</th>");
  expect(html.match(/<td>/g)).toHaveLength(8);
  expect(html).toContain("<td>(4)</td>");
});

test("formats prompts without making external links or images active", () => {
  const prompt = "**Read** [this](https://example.org) ![diagram](https://example.org/image.png)";
  const html = renderToStaticMarkup(<QuestionMarkdown prompt>{prompt}</QuestionMarkdown>);
  expect(html).toContain("<h1><strong>Read</strong> this diagram</h1>");
  expect(html).not.toContain("example.org");
});

const time = "<ruby>时<rt>shí</rt></ruby><ruby>间<rt>jiān</rt></ruby>";

test("renders pinyin in the prompt and Markdown tables without activating HTML", () => {
  const prompt = `**${time}**？\n\n| ${time} |\n|---|\n| 9:00 |\n\n<ruby onclick="bad()">一<rt>yī</rt></ruby><script>bad()</script><img src="https://example.org">`;
  const html = renderToStaticMarkup(<QuestionMarkdown prompt>{prompt}</QuestionMarkdown>);
  expect(html).toContain(`<h1><strong>${time}</strong>？</h1>`);
  expect(html).toContain(`<th>${time}</th>`);
  expect(html).not.toMatch(/bad\(\)|<script|<img|example\.org/);
});

test("keeps annotated choices and blanks inline without parsing them as Markdown", () => {
  const html = renderToStaticMarkup(
    <>
      <Choices
        kind="choice"
        rows={[{ label: `${time}<br>________`, options: [time] }]}
        choices={[]}
        update={() => {}}
      />
      <Gaps lines={[{ text: `${time}___`, gaps: [{}] }]} values={[]} update={() => {}} />
    </>,
  );
  expect(html).toContain(`<legend>${time}<br/>________</legend>`);
  expect(html).toContain(`<span>${time}</span>`);
  expect(html).toContain(`${time}<input`);
  expect(html).not.toContain("&lt;ruby");
});

test("matching shows ruby on radios with the original indices and keeps plain selects", () => {
  const render = (options: string[]) =>
    renderToStaticMarkup(
      <Matching
        kind="match"
        rows={[{ label: time }]}
        options={options}
        choices={[[1]]}
        update={() => {}}
      />,
    );
  const annotated = render(["9:00", time]);
  expect(annotated).toContain('role="radiogroup" aria-label="时间"');
  expect(annotated).toContain(`checked="" value="1"/><span>${time}</span>`);
  expect(annotated).not.toContain("<select");
  expect(render(["9:00", "10:00"])).toContain('<option value="1" selected="">10:00</option>');
});
