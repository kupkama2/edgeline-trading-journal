# Coach recording review

Use Node 22, installed project dependencies, FFmpeg and ffprobe on the machine with the recording. Run from the checkout. Use a private working directory **outside** Git, with sufficient disk space for the recording, extracted speech, chart frames and model output. Use only recordings you have permission to process and share. Keep tokens out of files and command arguments.

## Preview locally

```sh
node --import tsx script/coach-video.ts /private/video.mp4 /private/reviews local_lesson1
```

For a single public YouTube recording you have permission to download, install yt-dlp and use the explicit download option. It accepts a video link and excludes playlists and live broadcasts. For a live session, use its finished replay or an authorized local recording. This is separate from the existing scheduled PC routine.

```sh
node --import tsx script/coach-video.ts 'https://www.youtube.com/watch?v=ABCDEFGHIJK' /private/reviews auto --download
```

Without `--send` no API request is made. Inspect the clip folders inside the reported directory. Check for private details, other voices, weak audio and illegible axes. The worker samples a frame about every 20 seconds and retains the speech in 10-minute clips. It can miss quick drawings and context across clip boundaries. The timestamps are approximate.

## Request an analysis

Set `OPENAI_API_KEY` for the intended billing project. Repeat the preview command with `--send` to send speech and sampled images to the OpenAI Responses API using gpt-6.3-astra. Use the same input, id and folder. Paid usage applies. There is no automatic spend ceiling in the script. Provider settings and data policies apply even with `store:false`.

Completed clips are reused. A claimed clip without a result requires manual investigation before a new request to avoid duplicate charges. The summary includes reported input and output tokens. Review the generated `review.json` against the source before publishing. A conditional setup, historical example or uncertain number must stay clearly labeled.

## Publish notes separately

Use the trusted HTTPS root of your Edgeline deployment as `EDGELINE_URL` and the existing private `CALL_SHEET_TOKEN` in the local environment. This token has broader permissions than publication, so only use it on a trusted host. The publication command sends only the title and validated review to the dedicated video endpoint.

```sh
node --import tsx script/coach-video.ts publish /private/reviews/RUN_DIRECTORY/review.json 'Lesson title'
```

Open Call Sheet → Videos → Astra reviews. The time buttons seek the YouTube replay or a matching recording selected locally. A repeat with identical content is harmless. A different review for the same id is rejected. Review notes live outside calls, automation and the Trading Brain. They cannot place an order. No source media is sent to Edgeline.
