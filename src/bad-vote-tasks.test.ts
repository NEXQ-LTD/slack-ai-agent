import {
  BAD_VOTE_MODAL_CALLBACK_ID,
  MAX_SOURCES,
  buildBadVoteCommentModal,
  buildBadVoteTaskMessage,
  extractSourceLinks,
  formatBadVoteComment,
  parseBadVoteChannel,
  parseBadVoteCommentSubmission,
} from "./bad-vote-tasks";

describe("parseBadVoteChannel", () => {
  it("accepts a channel ID only", () => {
    expect(parseBadVoteChannel({ BAD_VOTE_CHANNEL_ID: " C0123ABC " })).toBe(
      "C0123ABC",
    );
    expect(parseBadVoteChannel({})).toBeUndefined();
    expect(
      parseBadVoteChannel({ BAD_VOTE_CHANNEL_ID: "#ask-nex-feedback" }),
    ).toBeUndefined();
  });
});

describe("extractSourceLinks", () => {
  it("finds Markdown, mrkdwn and bare links once, in order", () => {
    const answer = [
      "*ISO 27001* [cert](https://drive.google.com/file/d/a/view)",
      "See <https://github.com/NEXQ-LTD/ask-nex/blob/main/qa/x.md|qa/x.md>.",
      "Also https://www.notion.so/page-1, and [again](https://drive.google.com/file/d/a/view)",
    ].join("\n");
    expect(extractSourceLinks(answer)).toEqual([
      "https://drive.google.com/file/d/a/view",
      "https://github.com/NEXQ-LTD/ask-nex/blob/main/qa/x.md",
      "https://www.notion.so/page-1",
    ]);
  });

  it("caps the number of links", () => {
    const answer = Array.from(
      { length: 20 },
      (_, i) => `https://example.com/${i}`,
    ).join(" ");
    expect(extractSourceLinks(answer)).toHaveLength(MAX_SOURCES);
    expect(extractSourceLinks(undefined)).toEqual([]);
  });
});

describe("buildBadVoteTaskMessage", () => {
  const base = {
    messageLink: "https://x.slack.com/archives/C1/p1",
    voterId: "U1",
    channelName: "ask-nex",
    question: "What is <b>our</b> ISO status?",
    answer: "[cert](https://drive.google.com/file/d/a/view)",
  };
  const body = (m: { blocks: any[] }) => m.blocks[0].text.text as string;

  it("includes the question (escaped) for a public channel", () => {
    const text = body(buildBadVoteTaskMessage({ ...base, isPrivate: false }));
    expect(text).toContain("in #ask-nex");
    expect(text).toContain("What is &lt;b&gt;our&lt;/b&gt; ISO status?");
    expect(text).toContain("• <https://drive.google.com/file/d/a/view>");
    expect(text).toContain("<https://x.slack.com/archives/C1/p1|open the answer>");
  });

  it("drops the question and channel name for a private conversation", () => {
    const text = body(buildBadVoteTaskMessage({ ...base, isPrivate: true }));
    expect(text).toContain("private conversation");
    expect(text).not.toContain("ISO status");
    expect(text).not.toContain("#ask-nex");
    expect(text).toContain("drive.google.com");
  });

  it("says when no source was cited", () => {
    const text = body(
      buildBadVoteTaskMessage({ ...base, isPrivate: false, answer: "No idea" }),
    );
    expect(text).toContain("*Sources cited:* none");
  });
});

describe("comment modal", () => {
  it("round-trips the task location through the submission", () => {
    const modal = buildBadVoteCommentModal({ channel: "CF", ts: "9.9" });
    expect(modal.callback_id).toBe(BAD_VOTE_MODAL_CALLBACK_ID);
    const view = {
      private_metadata: modal.private_metadata,
      state: { values: { comment: { comment_input: { value: "  wrong date " } } } },
    };
    expect(parseBadVoteCommentSubmission(view)).toEqual({
      channel: "CF",
      ts: "9.9",
      comment: "wrong date",
    });
  });

  it("ignores empty comments and broken metadata", () => {
    const empty = {
      private_metadata: JSON.stringify({ channel: "CF", ts: "9.9" }),
      state: { values: { comment: { comment_input: { value: null } } } },
    };
    expect(parseBadVoteCommentSubmission(empty)).toBeUndefined();
    expect(
      parseBadVoteCommentSubmission({ private_metadata: "{oops" }),
    ).toBeUndefined();
  });

  it("escapes the comment", () => {
    expect(formatBadVoteComment("U1", "a <b> & c")).toBe(
      "💬 <@U1>: a &lt;b&gt; &amp; c",
    );
  });
});
