---
name: dlog
description: Write today's daily log entry from what the user says they did, and publish it. Use when the user types /dlog or asks to write, add or save a daily log. Not for project journals or application logs.
---

# Daily log

The user tells you, in any language, what they did today. Turn it into one log entry and publish it with `dlog`.

1. Write one short, general sentence in English, past tense, e.g. "Worked on a mobile game and edited videos."
   - The log is public: leave out project, client and people's names, details and private matters, unless the user asks
     for them.
   - Use only what the user said. Do not add work they did not mention.
2. Pick 1-3 short tags, e.g. games, apps, video, website, book, music, ai.
3. Run it:

   ```
   dlog "Worked on a mobile game and edited videos." games,video
   ```

   It writes today's log (or adds a bullet if there is one), rebuilds the index, commits and pushes to `main`. If the
   user asked to see the sentence first, show it and wait. Always pass the sentence: without it `dlog` waits for
   keyboard input. If `dlog` is not found, run `node scripts/dlog.js` from the repository root instead.
4. Reply in the user's language with the published sentence. If the push failed, say so.

If the user gave no description, ask what they did today.
