/**
 * Turn a 👎 Bad vote into a task in a Slack channel, so a bad answer leads to a
 * fix in the knowledge base instead of only a counter.
 *
 * Off unless BAD_VOTE_CHANNEL_ID is set (a channel ID, the bot must be a
 * member). On a Bad vote the bot posts the link to the rated answer, the voter
 * and the sources the answer cited, then opens a modal asking what was wrong;
 * the comment is posted as a reply in the task's thread.
 *
 * The question text is included only when the conversation may be logged in
 * full (public channel or allowlisted, see isFullContentLoggingAllowed); for a
 * DM or a private channel the task holds the link and the sources only.
 */

export const BAD_VOTE_MODAL_CALLBACK_ID = "bad_vote_comment";
export const MAX_SOURCES = 10;
export const MAX_QUESTION_CHARS = 500;
export const MAX_COMMENT_CHARS = 2000;

export const parseBadVoteChannel = (
  env: Record<string, string | undefined>,
): string | undefined => {
  const value = env.BAD_VOTE_CHANNEL_ID?.trim();
  return value && /^[CG][A-Z0-9]+$/.test(value) ? value : undefined;
};

/** Unique http(s) links an answer cites: Markdown, Slack mrkdwn and bare URLs, in order. */
export const extractSourceLinks = (answer: string | undefined): string[] => {
  if (!answer) return [];
  const links: string[] = [];
  const add = (url: string) => {
    const clean = url.replace(/[).,;:]+$/, "");
    if (!links.includes(clean)) links.push(clean);
  };
  const pattern =
    /\[[^\]]*\]\((https?:\/\/[^\s)]+)\)|<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>|(https?:\/\/[^\s<>|)\]`]+)/g;
  for (const m of answer.matchAll(pattern)) {
    add(m[1] || m[2] || m[3]);
    if (links.length >= MAX_SOURCES) break;
  }
  return links;
};

const escapeMrkdwn = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const truncate = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export interface BadVoteTask {
  messageLink: string;
  voterId: string;
  channelName?: string; // where the answer was given, already redacted for private channels
  isPrivate: boolean;
  question?: string; // dropped when isPrivate
  answer?: string; // only used to extract the sources
}

export const buildBadVoteTaskMessage = (
  task: BadVoteTask,
): { text: string; blocks: any[] } => {
  const where = task.isPrivate
    ? "private conversation"
    : task.channelName
      ? `#${task.channelName}`
      : "a channel";
  const lines = [
    `👎 *Bad answer* rated by <@${task.voterId}> in ${where}: <${task.messageLink}|open the answer>`,
  ];
  if (!task.isPrivate && task.question?.trim()) {
    lines.push(
      `*Question:* ${escapeMrkdwn(truncate(task.question.trim(), MAX_QUESTION_CHARS))}`,
    );
  }
  const sources = extractSourceLinks(task.answer);
  lines.push(
    sources.length
      ? `*Sources cited:*\n${sources.map((u) => `• <${u}>`).join("\n")}`
      : "*Sources cited:* none",
  );
  lines.push(
    "_To close: fix or add the answer in `qa/` of ask-nex (PR), then react ✅ here._",
  );
  const text = lines.join("\n");
  return {
    text: `Bad answer rated by <@${task.voterId}>`,
    blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
  };
};

export const buildBadVoteCommentModal = (privateMetadata: {
  channel: string;
  ts: string;
}): any => ({
  type: "modal",
  callback_id: BAD_VOTE_MODAL_CALLBACK_ID,
  private_metadata: JSON.stringify(privateMetadata),
  title: { type: "plain_text", text: "What was wrong?" },
  submit: { type: "plain_text", text: "Send" },
  close: { type: "plain_text", text: "Skip" },
  blocks: [
    {
      type: "input",
      block_id: "comment",
      label: { type: "plain_text", text: "Your comment (optional)" },
      optional: true,
      element: {
        type: "plain_text_input",
        action_id: "comment_input",
        multiline: true,
        max_length: MAX_COMMENT_CHARS,
        placeholder: {
          type: "plain_text",
          text: "Wrong fact, missing source, outdated document, expected answer...",
        },
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "The task is already logged. Your comment is added to it, visible to the feedback channel. No patient data.",
        },
      ],
    },
  ],
});

/** The comment typed in the modal, and where to post it; undefined when there is nothing to post. */
export const parseBadVoteCommentSubmission = (
  view: any,
): { channel: string; ts: string; comment: string } | undefined => {
  try {
    const meta = JSON.parse(view?.private_metadata || "{}");
    const comment = String(
      view?.state?.values?.comment?.comment_input?.value ?? "",
    ).trim();
    if (!meta.channel || !meta.ts || !comment) return undefined;
    return {
      channel: meta.channel,
      ts: meta.ts,
      comment: truncate(comment, MAX_COMMENT_CHARS),
    };
  } catch {
    return undefined;
  }
};

export const formatBadVoteComment = (userId: string, comment: string): string =>
  `💬 <@${userId}>: ${escapeMrkdwn(comment)}`;
