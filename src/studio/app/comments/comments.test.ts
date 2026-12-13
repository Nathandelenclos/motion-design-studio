import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommentHistory } from "./index.js";

describe("The video comment history", () => {
  it("shows status, inclusive frames and resolution notes as text", () => {
    const markup = renderToStaticMarkup(
      createElement(CommentHistory, {
        comments: [
          {
            id: "first",
            startFrame: 3,
            endFrame: 3,
            text: "Adjust <title>",
            status: "open",
          },
          {
            id: "second",
            startFrame: 4,
            endFrame: 7,
            text: "Hold the shot",
            status: "resolved",
            note: "Held five frames.",
          },
        ],
        seek: () => {},
        canSeek: true,
      }),
    );
    expect(markup).toContain("Frame 3");
    expect(markup).toContain("Frames 4–7");
    expect(markup).toContain("Adjust &lt;title&gt;");
    expect(markup).toContain("Open");
    expect(markup).toContain("Resolved");
    expect(markup).toContain("Held five frames.");
  });

  it("describes empty history and disables unavailable preview seeking", () => {
    const render = (
      comments: Parameters<typeof CommentHistory>[0]["comments"],
    ) =>
      renderToStaticMarkup(
        createElement(CommentHistory, {
          comments,
          seek: () => {},
          canSeek: false,
        }),
      );
    expect(render([])).toContain("No comments yet");
    expect(
      render([
        {
          id: "first",
          startFrame: 0,
          endFrame: 0,
          text: "First frame",
          status: "open",
        },
      ]),
    ).toContain('disabled=""');
  });
});
