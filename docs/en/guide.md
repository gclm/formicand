# User guide

[简体中文](../guide.md) | English

For installers, first launch and a first task, see the [product page](../../README.md#getting-started). Screenshots use sample projects and illustrative measurements.

- **Everyday use** — [Start working](#start-working) · [From a draft to delivery](#from-a-draft-to-delivery) · [File preview](#file-preview) · [Browser side panel](#browser-side-panel)
- **Several computers** — [Formicand Queen](#formicand-queen) · [Send work or switch](#send-work-to-a-computer-or-switch-to-it) · [Track work](#track-work-across-computers) · [Command-line installation](#command-line-installation)
- **Settings and data** — [Configuration](#configuration) · [Updates and data](#updates-and-data) · [Built-in capabilities](#built-in-capabilities) · [Privacy](#privacy)

## Meet the team

|                                                                   | Role         | What it does                                                                    |
| ----------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------- |
| <img src="../assets/readme/role-maestro.webp" width="40" alt="">  | **Maestro**  | Leads each project. Talks with you, edits code and runs checks                  |
| <img src="../assets/readme/role-executor.webp" width="40" alt=""> | **Executor** | Takes development tasks from Maestro in a separate process                      |
| <img src="../assets/readme/role-reviewer.webp" width="40" alt=""> | **Reviewer** | Read-only. Examines the full change independently                               |
| <img src="../assets/readme/role-queen.webp" width="40" alt="">    | **Queen**    | Stays on one computer, remembers what you tell her and sends work to the others |

## Start working

If you see “Connecting to the local service…” at startup, the workspace opens as soon as it’s ready. If the connection fails, select **Show startup log** to investigate, then **Retry**.

### Connect a model

If you’re signed in to Codex, Claude Code or Antigravity (`agy`) on the computer running the backend, click **Open settings** next to **Connect model** on the welcome screen, then **Use a local program**. Pick a program and model to start chatting without adding an API key. You can also open **Settings → Models** and click **Choose a default model** to select one for Maestro.

To connect an API provider, follow these steps.

1. Under **Settings → Models → Connect with an API key**, choose a provider and enter an API key if needed. Choose **Custom** for the full list or to enter the endpoint and API format yourself. If you already have a provider, click **Add** next to **API providers**.
2. Select **Add and fetch models**, pick a model that supports **streaming and tool calls**, then choose **Add models**. If the list is empty, choose **Add manually** in the provider details and enter a model ID.
3. Select **Check** in the provider details. Look for “Connected, tool calls available.” The check sends a real request to the first model in the list and may incur a small charge. You can [assign different models to each role](#models-and-roles).

### First task

You can chat as soon as you connect a model. To work with project files, start by asking Maestro to show you around the codebase.

1. Select `+` next to **Project** in the sidebar. Choose **Local folder** for an existing directory or **Git address** to clone a repository. You can keep the folder name or enter your own.
2. Project agents and skills can run scripts. Check their source before granting trust. Right-click a project name to open its folder in your file manager.
3. Select `+` next to the project name to start a session. Try sending this message.

> Look through the project root. Find the entry points and startup commands, and show me how you identified them. Leave the files unchanged.

Select a file in the reply to [read it alongside the conversation](#file-preview). When Maestro needs a decision, select **Answer** above the message box. You can collapse the options while Maestro continues work that doesn't depend on your answer.

In the desktop app, use the title bar's Back and Forward buttons or your mouse's side buttons to revisit recent conversations. When focus is outside a text field, you can also press `Alt + ←` or `Alt + →`. At either end of the history, you stay in the current conversation.

Long conversations open at the latest messages. Scroll to the top to load earlier ones. When you revisit a conversation still in memory, the app restores your reading position and checks for updates in the background. After a brief disconnect, you can keep scrolling through the same history.

After a restart, the app can show the most recent cached page once it verifies access and checks the conversation list on this computer. Conversations from other computers stay in memory only while the window is open. If authorization expires, the app hides the conversation and clears the local conversation cache. Select **Reauthorize** in the banner to return to your draft.

In a wide **Work** window, the project list and conversation share one panel. Drag the exposed right edge of the sidebar above the list to resize it. Double-click that edge to restore the default width.

In **Settings → General → Appearance**, follow the system or choose Light, Dark, Ecosia or Yuna. Adjust the font size on the same page.

<details>
<summary>Polish a draft, check sources or undo an answer</summary>

- Select the little ant at the top right of the message box. **Polish prompt** puts the revision back in the draft for you to send. Choose **Undo polish** before editing again to restore the original.
- Scroll up to read earlier messages. Collapsing or expanding the left sidebar keeps your place in the conversation. Scroll back to the bottom to follow Maestro’s reply as it arrives.
- Long messages you send to Maestro or Queen show the first five lines. Code blocks longer than 15 lines in replies also fold. Select **Expand** to see the rest. Copying includes the full text.
- Maestro and Queen share the image viewer and file preview panel. Open an image to zoom in or out. Use the arrow keys to move between images attached to the same message. Documents open beside the conversation or fill the work area in a narrow window. Press `Esc` to close the preview. When Queen supports downloads, select **Download** to save the original. Archives download directly.
- Open the activity in a Maestro or Queen conversation to see each command, file name and result. Select a row with an arrow for a preview. Failed commands show the last 12 lines first. Expand a long result to scroll inside it, then select **Collapse** to return to the preview.
- A file read shows the line count for a whole file or the line range for a partial read. Expand the row to see how many lines remain. Hover over the code and select **Copy** to copy all retained lines from this read, without line numbers or the continuation notice.
- Expand file changes to see additions and deletions for each file. Hover over a path or focus it with the keyboard to see it in full. Switch between **Inline** and **Side by side**, collapse a file, or select **Copy change** to copy all retained changes for that file.
- Queen marks shortened tool results with **Content truncated**. Counts reflect the original result. Expanding or copying gives you the part Queen kept, including the end of long command output where errors often appear.
- Queen shows progress when a background job reports how many items are done and how many there are in total. Delivered files in the tool record show a version and size. Select a file to open that version, then **View latest** if a newer version is available.
- File searches show how many files matched and how many matches were found. The preview lists up to three matches in each of the first two files. Team progress lists unfinished and failed subagents first. Select a web search result’s title to open its source.
- Open a tool row that returned images or screenshots to see them as they were at the time. Captions show the file name, dimensions or click location when available. Queen keeps recent images in memory. After Queen restarts or clears an older image from its cache, you’ll see **Image unavailable** in its place.
- Prototype screenshots can include the board, capture area and layout checks. **No overflow or clipped text detected** covers those two checks. **Automatic playback** separates passed routes, failed routes and unlinked controls. If another layer blocks a click, open the record to see which layer got in the way.
- To inspect the arguments and result, hover over a tool row and select **Raw record** at the end. Select it again to return to the formatted view. You can also press `Tab` to reach the button and `Enter` to switch views.
- Select the source count at the bottom right of a reply to see page titles and open the originals. Each page the agent successfully read counts once per reply.
- You have three seconds to undo a regular answer. You can skip optional questions.
- Select **Review proposal** to review changes such as creating an agent. After you confirm, reject, or send feedback, the next pending proposal opens automatically. Each proposal needs its own decision. Select **Collapse** to pause the review.
- During long tasks, Formicand saves any tool output over 20,000 characters and keeps a link to the original. While space allows, it keeps recent results in context even after several short steps. As the window fills, it reduces the limits on individual results and the total output per step. When Formicand clears older output, it keeps the tool call and the original entry ID. Maestro can use the ID to read the original in pages. Recently retrieved material gets temporary protection.
- Maestro can note open questions. During a normal window change, the model summarizes progress. You can still find the original by tool and command. Try asking “Check the original log from running `npm test` in Bash. Did the integration tests run?”
- You can ask Maestro how to use Formicand, for example, “Where can I see what changed?”

</details>

### Import sessions from other tools

Open **Settings → Tools → Import sessions → Choose sessions**. Formicand finds local Codex, Claude Code and Antigravity CLI (`agy`) sessions on the selected computer and groups them by project folder. Expand a project and select a title to preview recent messages.

- Check a project to import the whole group, or check individual sessions. When a source or search filter is active, the project checkbox applies to matching sessions. The total includes earlier selections hidden by filters.
- **Create** adds a project for the existing folder when you import. **Restore** brings an archived project back. If a folder is unavailable, choose a destination project for that group. If there are no projects to choose from, add one in the sidebar and reopen the import dialog.
- Select **Import**, then open a session in the sidebar to continue. Previously imported sessions are skipped. If any sessions fail, the results show the reason for each one. **Retry** imports only the failed items. Closing the dialog stops the remaining queue and keeps completed imports.

Imports include user and assistant text through the last completed reply. OmniSession processes the history and caches a search index locally. It redacts recognized credentials on export. The original history stays in place. Tool calls, files and running processes stay with the original tool.

### Inspect a subagent’s work

Select a running subagent under its conversation in the left sidebar. To revisit a finished assignment, expand the process under the corresponding reply in the main conversation and select the assignment. Both open in the same conversation panel.

Read the task Maestro assigned, follow the subagent’s replies and status, or expand a tool call to see its recorded inputs, outputs, and images. The view updates while the subagent works. Long histories appear in batches. Scroll up to see earlier steps.

This view is read-only. Opening a subagent or switching from its details to Queen preserves the main conversation’s unread marker. Choose **Back to chat** or press `Esc` to return to your place in the main conversation and continue your draft.

## From a draft to delivery

Imagine you're building Atlas, a map app. You want people to find their saved places offline. In **one conversation**, you can try the change, inspect the diff and read the benchmark report before deciding whether to merge.

| Goal        | What to ask                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Try an idea | “Let people search saved places offline. Show me the diff before committing.”                                             |
| Refine it   | “Add city search, compare response times and generate an HTML report.”                                                    |
| Deliver it  | “Use this version. Have it reviewed independently, then merge into the local target branch once checks pass. Don’t push.” |

By default, a trial change (Direct) gets its own Git worktree. Follow-ups in that session reuse it, and the conversation shows the cumulative diff. Maestro can carry the draft into development when you’re ready. You can also ask for delivery from the start.

### Delivery view

Open **Delivery view** on the right to follow **Recorded → Develop → Review → Merge → Delivery**. A draft stays in the conversation until you take it into development.

Drag the left edge of **Delivery view** to resize it. Double-click the edge to restore the default width. When **Files** shares the right column, closing it keeps the width you chose. You can resize the floating panels on an expanded canvas without changing the split view.

- **Development.** Maestro works against the completion criteria, runs checks and can delegate parts of the work to an Executor.
- **Review.** Maestro can check routine changes. A read-only Reviewer examines the full change if you request independent review or it touches paths your project lists for review in `AGENTS.md`. After revisions, the latest review applies.
- **Merge and delivery.** Formicand checks the change against the target branch before merging and records delivery afterward. To trace a file, ask Maestro “Which requirement last changed `search.ts`?”

When several projects are active, switch to [Observe](#track-work-across-computers) to see which tasks need your input.

## File preview

Open `benchmark.html` under **Attachments** in the progress panel. While reading it, ask Maestro “Why does offline search save more time as the collection grows?” Select **Files** at the top of a conversation to find attachments, deliverables, project files and changes by name or path.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/screenshots/files-en-dark.webp">
    <img src="../assets/screenshots/files-en-light.webp" width="100%" alt="The Atlas HTML report opens beside Maestro’s answer and compares remote and local search times for five collection sizes.">
  </picture>
</p>

The window keeps recently viewed images, documents and PDF pages in memory until it closes or needs the space. When you reopen a cached conversation file, Queen checks its version where supported and sends the content again only if it changed. References to originals are checked again on each open. If an image fails to load, select **Retry**.

On desktop, supported sources stream audio and video as you seek. Closing the preview stops the transfer. Older sources send the whole file first. Downloads always save the complete original. When you pause on a PDF page in a task output, a sent upload or a Queen delivery, Formicand loads the next page in advance.

Drag the divider to resize the reader, or double-click to reset it. Use `⌘F` or `Ctrl+F` to find text. Returning to a file restores your reading position. In narrow windows, press `Esc` to return to the conversation.

<details>
<summary>File formats, attachment limits and references to local files</summary>

- **Preview before sending.** Select an attachment in a draft to open it. In Maestro, click an image to see it at full size. Use the left and right arrow keys to browse the other images in that message.
- **File references.** In Maestro and Queen replies, file links show a file type icon. For example, `.exe` files use the binary file icon. Files you can open appear as rounded labels in a sentence or as file cards on their own lines. Select one to see a preview or download options. Windows drive paths refer to files on the Windows computer running the session.
- **Line numbers.** When Maestro cites a specific line, select the filename or line number to jump to it. For example, `L12` next to `week.test.js` means line 12. Hover to see the full path. In lists of code references, explanations move below filenames in narrow windows.
- **Preview and source.** Switch between the rendered view and source for Markdown, static HTML, CSV, TSV and Mermaid. HTML keeps embedded styles and blocks scripts and external resources. In Markdown, follow links in the table of contents or a table to jump to a section. External links show site icons.
- **Documents and images.** Preview images, PDFs, text, code, single-column Word documents (`.docx`) and read-only Excel sheets (`.xlsx`). The built-in PDF viewer supports files up to 128 MiB. Open password-protected PDFs in another app. PowerPoint (`.pptx`) previews show extracted text. Word and Excel files over 20 MiB or those that fail to render fall back to extracted text or a download. Hold `⌘` or `Ctrl` while clicking a file link to open it in the system default app.
- **Attachments.** Dropping, choosing or pasting a file stores a copy. To reference a live original on this computer, use the `+` menu or hold `Option` or `Alt` while dropping a file. Dropping a folder references its immediate listing. Maestro accepts up to 10 attachments per message, 25 MiB each and 100 MiB combined. Patches, notebooks, archives and audio or video are supported. Maestro and Queen both include PDF viewing and text extraction, Office text readers, image conversion and file search. Archive cards download the original. Ask the Agent to list or read files inside an archive. Video frame extraction and transcription require [local tools](../development.md#附件读取).

</details>

### Try a prototype and send comments together

Ask Maestro to design a dashboard with an overview, a reply form and a confirmation on the same canvas. The canvas opens as soon as Maestro enables the design tools. The progress row shows **Drawing the design** while Maestro works on the prototype. A card appears in the conversation after the first board is saved. Boards saved together appear in sequence, with colorful cursors drawing different areas at the same time. If you close the canvas, it stays closed for that request. Stopping after a save immediately shows the latest version. In a conversation with older designs, an automatically opened canvas closes when the request ends without saving. With **Reduce motion** on, layers appear directly and an orange outline marks the active board. If you are reading a file or viewing another design, your current view stays in place. The canvas also stays closed when a narrow window would cover unsent text.

Describe the main object and the state you want to see. Try “Design a mixer with the vocal track selected. Show its waveform, playhead and level.” You can then ask “Change only the vocal track’s meter.” Maestro can target a layer in a specific component instance even when the same layer name appears in other tracks.

**Each successful batch updates the same design file immediately.** In **Files**, filter the current conversation by design type. Select a filename to open the canvas or use the download button to save a `.formicand` copy. Each reply has at most one card per design. Select **Open prototype** or a design link in any reply to see the latest saved version. Leave the canvas open to watch new boards and layers appear as Maestro draws them in later turns. You can still open the file if you stop generation, run out of credits or restart the app.

The three icons at the top right are **Designs**, **Files** and **Delivery view**, from left to right. Select the **Designs** icon to open the canvas. The icon pulses while Maestro draws. An orange dot marks new or changed designs you have not viewed. The most recently updated unread design opens first. Select the title at the top left of the canvas to switch designs.

When you open a saved design, the canvas slides into place with the design name and board count. Once the panel is open, the design starts loading. A ripple of light moves across the dots in the center of the canvas, and the design fades into place when ready. You can expand or close the canvas at any time. With **Reduce motion** on, loading starts immediately. For designs with many layers, a preview appears first and the remaining layers fill in without shifting the view. If you reopen a design shortly afterward, the canvas checks its version and can reuse unchanged content.

When there’s enough room, the conversation and canvas sit side by side. **Delivery view** and **Files** share the right column. Click an exposed title to bring that panel forward. The × beside a title closes just that panel. In a narrow window, the conversation and canvas join the stack. Switching panels keeps your message draft and your place in the open file.

When you switch conversations in the sidebar, the canvas follows your selection and stays expanded or in split view. On your first visit, it shows the most recently saved design or an empty state if there are no designs. Returning to a conversation restores the last design, canvas position and zoom.

Use the thumbnails at the top to focus a board, or drag empty space to pan. Hold Space and drag to pan over controls. Drag a divider to resize a column or double-click it to reset the width. Select the outward arrows to expand the canvas. As you pan, boards can move behind the translucent conversation list. The dotted grid stays visible only outside the boards. You can still select a conversation. Select the inward arrows to return to split view. To close the expanded canvas, select the Möbius loop (**Designs**) at the top right of the conversation. Select it again while the canvas is closing to reverse the transition.

Expanding or restoring the canvas keeps **Files** and **Delivery view** open or closed as you left them, in the same order. When expanded, the panels float above the canvas. Click the canvas to dismiss them. Closing the design leaves the other panels open. If the canvas stylesheet fails to load, select the same card to retry.

1. Use **Try** to interact with buttons, inputs and options. **Restart** resets the controls and returns to the first board. Choose **Inspect layers** in the bottom toolbar and click text, a shape or a control to see its position, size, colors, typography and layer path. Instances also show the component, variant and theme. Use the up arrow to inspect the parent or press Esc to return to Try.
2. In **Comment**, click an element or drag a rectangle. Write a suggestion and choose **Save draft**. Selecting another element automatically saves a non-empty draft. You can collect comments across boards. Open **Drafts** to locate, edit or delete a comment.
3. Send the batch to Maestro as one message. **Only boards marked in this batch can change.** To change other screens, ask in chat, for example, “Apply the blue and white porcelain palette to every board.” The composer keeps its own draft and attachments. If sending fails, retry the saved comments from **Drafts**. Select a comment in the conversation to locate the current layer or marked region. If the layer was deleted, you’ll see a notice alongside the original comment.
4. The default view adjusts when boards grow or Maestro adds a board. If you pan or zoom, the canvas keeps your view until you select **Fit all boards**. Updates preserve your current tool and the state of unchanged controls. If you’re typing in a prototype field or writing a comment, updates appear when you leave the field or save or cancel the comment. To keep two alternatives, ask Maestro to duplicate the design before editing or place both ideas on separate boards.

**Edit on the canvas.** In **Inspect layers**, pick an element or choose it in the layer list. Drag the bottom-right handle to resize a layer. Drag the layer or use the arrow keys to move it. Hold Shift for 10-pixel steps. Moving an item in automatic layout gives it absolute positioning. Shift-click to move several layers or align siblings. Change text, color, size or a click destination and select **Apply**. You can also add notes, duplicate, delete and create components. Ask Maestro to shorten the selected heading. Use ⌘Z or Ctrl+Z to undo and add Shift to redo. History expires when the app closes or another writer changes the design.

Describe who will use the screen, what they need to notice first and what happens when they click. For example, “Design a node console for the on-call team using Technical Console 1 and the Electric Cobalt palette. Make it easy to spot an overloaded node and open its logs for that time range.” You can also let Maestro choose a built-in style. Edits keep the existing visual direction by default.

Start with the home page and add detail screens one at a time. For a local change, try “Center the eight month labels under the Atlas bars and keep everything else in place.” A failed batch rolls back. Ask Maestro to undo or redo several changes within the same editing session. After an interruption, ask Maestro to continue the portfolio in the same conversation.

When several new designs arrive together, only one opens automatically. Select another design from its conversation card or the list on the canvas.

Try “Place the test site on the canvas and turn the pricing section into editable layers.” The design opens with a saved image. Choose **Try website** to click, type, scroll or refresh in an isolated browser. **Actions affect the real website.** Choose **Exit website**, press Esc while the website has focus, or switch to inspection or comments to end the session. The preview starts without your or Maestro’s login session. Saved addresses retain the origin and path. Pages that depend on sign-in, query parameters or fragments may open in a different state.

You can also ask Maestro to open a plan in the built-in browser, capture the current pricing table on the canvas and import a second copy as editable layers. Capturing from the same tab preserves selections and expanded sections. For a phone or landscape tablet capture, specify the device, zoom and scroll position. **Try website** starts at the requested zoom and scroll position. For a static reference, specify an element, the viewport or the entire page.

For an implementation check, ask “Compare the home board with the test site at 1280 × 800 and mark the differences.” Maestro can match regions and states, report size mismatches and compare pixels. Models with image input receive the design, the website and a difference map with changes in pink. Imported text and containers remain editable, including text over gradients and images. Images and complex graphics use bitmap crops. Dynamic content, unusual layouts and missing assets can affect the comparison.

If PingFang SC or Songti SC is installed, Maestro can size Chinese labels automatically using that font. System fonts stay on the device. A device without the font uses a fallback. For consistent type across devices, supply a WOFF2, TTF or OTF font you can embed, or choose built-in Inter, IBM Plex Mono, Space Grotesk or Chakra Petch.

Ask Maestro to trace a bitmap into editable color shapes, draw a scale from parameters, adjust a mesh gradient at several points or add a material that responds to time and pointer position. There are 8 built-in drawing scripts and 51 materials. Try “Draw a line chart with editable values on textured paper.” You can also ask “Turn this photo into a duotone, add grain to the whole group and make a glass card refract the pattern behind it.” Tell Maestro which pixels to use. Choose the source image for a photo filter, the current object for a group effect, or the layers behind the card on the same board for refraction. Replacing an image, moving the card or toggling the background updates the preview. Screenshots, exports and layers beyond the animation budget use the first frame.

For additional Latin fonts, request a family and weight from Google Fonts. A successful download embeds the font in the design. The configured image service can generate icon sets and editable vectors or remove and replace backgrounds. Background edits send the selected image to that service. Vectors may be traced from a bitmap, so detail depends on the source.

You can ask Maestro to highlight the selected tab as it switches panels, or to change the play icon to a pause icon during playback. Selecting the active tab again keeps it open. Monospaced code wraps at word boundaries. Maestro receives a warning if the text is cut off.

Ask Maestro to try the links on the home page, including the back and close buttons. You can also give it a specific sequence such as switching to the grid, opening Contact, dismissing the popover and returning to the list. It can try the prototype in an isolated offline preview and check which element received the click, whether the button was enabled, whether the popover opened and which screen appeared. You can also ask it to scroll to the footer in a 600-pixel-high window and open the contact details. Trying a flow leaves the design unchanged. Look for missing destinations and controls that still need testing. Interrupted or failed checks with expected outcomes run again when Maestro resumes editing.

Models with image input can view the full design, individual boards, details and screenshots after actions. Expand the activity to see which images show the initial state, a specified state or a particular test step. Showing a hidden popover directly lets Maestro inspect its layout. Testing whether the button opens it requires an actual click. Screenshots capture only the prototype. Models without image input can still check positions, clipping and overflow. Screenshots and automated interactions require a working preview browser on the computer running Maestro.

You can ask Maestro to use a consistent icon style, for example “Use Lucide for the navigation bar and layout-dashboard for Overview.” Prototypes include Lucide, Feather, Phosphor and three Material Symbols styles (Rounded, Outlined and Sharp) for offline use. New designs default to Lucide. Buttons can place an icon on either side of the label. Material Symbols supports adjustable stroke weight. If a name is missing, Maestro checks the other libraries before using a square placeholder. Comment on it to request a replacement.

Ask Maestro to turn a repeated button or card into a component. You can edit its appearance everywhere and still give individual cards different titles and contents. Try “Make small and large buttons and show these three screens in light and dark themes.” Import a component from another design in this conversation to edit an independent copy. Link it to follow changes to its source. If the source becomes unavailable, the saved component stays visible.

Attach images or ask Maestro to reuse images from the current task, including files saved as task outputs by other tools. Existing images work without an image generation model. Maestro can also use public HTTPS images and stock photos. In **Settings → Tools → Stock photos → Configure**, click the key icon to enter a Pexels or Pixabay API key or an Unsplash Access Key. Wikimedia Commons works without a key. Turning a library off keeps its key.

Ask for a specific source, such as “Find a snowy mountain photo on Unsplash”, or let Maestro choose. Automatic searches try Pexels, Unsplash, Pixabay and Wikimedia Commons in order, skipping unavailable libraries. A request that specifies a library stays with that library. Open the layer inspector to see the photographer and source. If a replacement fails, a layer with a single image keeps the original and its credit. Other changes still save.

Unsplash photos in designs, HTML and SVG use source links and require an internet connection. For offline use, ask for Pexels, Pixabay or Wikimedia Commons. Their images are embedded in the design.

To generate images, add a model that supports the OpenAI Images API to an API provider, then select it under **Settings → Models → Default models → Image generation model**. Generation uses the address and key of that provider. Provider charges may apply. Select **Inactive** to turn off generation. You can open the board while images load. If generation fails, the frame returns to its original colour or single photo. Ask Maestro for the error code and request ID, or ask it to replace that image. For HTTP 429, follow the suggested wait time if the provider reports a rate limit. For a credit or spending limit, check the organization and project associated with the image API key. Each design file can be up to 40 MiB.

Ask Maestro to check text wrapping at widths of 390 and 768 pixels and try the submit button on the narrower screen. These checks preserve the original size. A local font may fall back to another face on a different computer.

To share the design, ask for an interactive HTML file and a multipage PDF of the home screen and all detail screens. Download the HTML file from the deliverables and open it in a browser. Include every screen you need to navigate to. You can also export individual boards or layers as PNG, JPEG, WebP or SVG. An export is a separate file and stays unchanged when the design is edited.

Ask Maestro to use auto layout for a booking button and its price. A longer label expands the button and moves adjacent items. You can specify gradients, shadows and letter spacing. The default line height depends on the built-in font and its size. To keep the same line spacing across fonts, specify a line height in pixels. Text sized to its content wraps at the container’s inner edge. Auto layout frames show their children’s shadows by default. You can request clipping. Boards always clip. A footer can follow the active list or grid, and a popover can stay attached to its button. Maestro receives up to ten new or worsened overflow, clipping or text overlap warnings in the summary and can inspect any region separately.

## Formicand Queen

Queen is a personal assistant that runs on one of your computers. Keep separate conversations for different topics and continue any of them on another paired computer. Ask Queen to [send a task to Maestro](#send-work-to-a-computer-or-switch-to-it), or give her a report to analyze directly.

> Use the Atlas report to plot remote and local search latency. Add a slider so I can adjust the alert threshold.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/screenshots/queen-en-dark.webp">
    <img src="../assets/screenshots/queen-en-light.webp" width="100%" alt="Queen plots both Atlas search methods with a slider for the alert threshold. The Activity panel shows jobs on two computers and a question waiting for an answer.">
  </picture>
</p>

Move the slider to update the threshold and the line on the chart together. Use **Activity** and **Files** on the right to [follow work across conversations](#follow-background-work).

### Chat about separate topics

Click **Queen** in the sidebar to open the main conversation. Queen creates a conversation automatically when you link a channel such as Weixin Bot or Telegram.

The sidebar shows linked channels with at least one unarchived conversation. Hover over **Queen** and click the arrow on the right to hide or show the entire channel list. Click a channel’s logo or name to expand or collapse that channel, then choose a conversation. Hiding the list keeps your current conversation, draft and expanded channels in place. With the sidebar collapsed or the window narrow, click the conversation title at the top to open the list.

When you unlink a channel, the channel and its conversations disappear from the list. If you were viewing one of them, Queen takes you back to the main conversation. Linking the channel again starts a new conversation.

- **Work in parallel**. Ask Queen to analyze a report in the main conversation while you plan your week in your Weixin Bot chat. Each conversation has its own queue. Switching leaves the others running. With the composer and attachment tray empty, click Stop or press `Esc` to stop the current turn in the selected conversation.
- **Resume after a restart**. Queen picks up each conversation’s queued messages in order. If a turn was interrupted while running, check which steps completed before retrying it.
- **What stays separate**. Each conversation has its own history, working folder, attachments, approval requests and files. Drafts stay on the current computer. You can switch conversations without changing what another computer displays.
- **What’s shared**. All conversations use the same personal memory, custom instructions, model settings, skills and MCP servers. If you change the reasoning effort in one conversation, each other topic uses the new setting from its next turn.
- **Manage personal memory**. Say “Always lead with the conclusion in reports” or ask Queen to forget one detail and keep the rest of an entry. Deleting a memory leaves chat history intact. One-time instructions apply to the current task. Project rules stay with the project on its computer.
- **Organize conversations**. Hover over a topic and click the pencil to rename it or the archive icon to hide it. Archiving keeps the history and leaves ongoing work running. Expand **Archived conversations** and click the restore icon to return a topic to the list.

The `queen chat` command and older clients use the main conversation. When Queen starts after an upgrade, it automatically deletes empty, untitled conversations created manually in older versions, including archived ones. Queen keeps the main conversation and any conversations with a channel binding, messages, files or work.

### Manage Queen’s skills and MCP servers

Open **Settings → Queen** on a paired desktop. Check the computer name or address to the right of the Queen heading. A green dot means Queen is connected. A red dot means the connection is down. The heading and tabs stay at the top as you scroll. Queen conversations share these settings. The Skills and MCP pages in the workspace sidebar have their own configuration. If prompted, update Queen on the computer shown.

- **Skills**. Select **Add skill**. Enter a Git repository URL or an absolute folder path on Queen’s computer, or upload a ZIP from this desktop (up to 20 MB). Select **Read**, review the source, scripts and any replacements, then choose which skills to install. Disabling a skill keeps its files. Deleting it removes the installed copy on Queen’s computer.
- **MCP**. Select **New server** and choose **Local command** or **Remote URL**, or use **Paste JSON** to import multiple servers. The command, arguments and working directory apply on Queen’s computer. A connection test runs that command or contacts the URL, so use trusted sources only. Enter credentials in environment variables or request headers. Leave a saved value blank to keep it. Re-enter credentials when changing the server host, port or protocol, or the command, arguments or working directory. Queen does not yet support browser sign-in from this page. After saving, you can inspect tools, change their visibility, or disable or remove a server.

Queen reloads changes automatically after the current turn. You can also ask Queen to add or remove a skill or server in a conversation. Check the approval card there and enter secrets only in its dedicated fields.

### Connect a private chat

Configure Queen’s model first. On a paired Formicand desktop, open **Settings → Queen → Channels** between **Connection** and **Version**. Check the computer name or address at the top. You can also open **通道** (Channels) from Queen’s menu bar or tray window on the computer running Queen. Both windows manage the same connections.

If Channels asks you to update Queen, update Queen on the computer shown at the top. Updating Formicand locally leaves Queen on another computer unchanged.

Expand a platform, enter the application details and choose **Start binding**. Weixin Bot requires no application details. Choose **Start binding** and scan the QR code on this page. Click **Copy** and send the full code in a private message to the bot from your own account. If typing it, include `绑定` followed by a space and the eight letters or digits. Letters are case-insensitive. The code expires after ten minutes or five incorrect attempts. Start the binding process again if it expires. Keep it private. The linked account can direct Queen to operate your computer as you. Only your own original messages enter this private conversation. Enable [group chats](#use-queen-in-a-group) individually.

- **Feishu** (`feishu`). Enable the bot in a custom enterprise app. Request `im:message.p2p_msg:readonly` and `im:message:send_as_bot`. Enter the App ID and App Secret. Once Queen connects, subscribe to `im.message.receive_v1` using a persistent connection, publish the app and grant yourself access. Start again if the code expires.
- **Weixin Bot** (`weixin`). The paired desktop displays the QR code even when Queen runs on another computer. If no confirmation arrives, choose **Refresh** and try again if the status is still **Not linked**. Scan with your own Weixin account with ClawBot access. Enter the code from your phone on the page where you started binding or in the terminal. Then send the code to ClawBot privately. Only self-binding is supported. Revoke and bind again if the session expires.
- **QQBot** (`qqbot`). Create a QQ bot with one-to-one events and WebSocket access. Enter its AppID and AppSecret and grant yourself access. Add yourself to the test list in sandbox mode. QQ allows four replies per direct message within 60 minutes. Queen reserves the final minute and sends further reports as proactive messages, subject to platform and recipient permissions.
- **Telegram** (`telegram`). Create a dedicated bot with @BotFather and enter the Bot Token. Turn off its webhook and other polling clients so Queen can use long polling. Open a private chat, press Start and send the code.
- **Discord** (`discord`). Create a bot in the Developer Portal, enter its Bot Token and invite it to a shared server. Allow direct messages and send the code in a one-to-one DM with the bot. Queen works without the privileged Message Content intent.
- **Slack** (`slack`). Create a dedicated app in Socket Mode with an App-Level Token scoped to `connections:write`. Grant the bot `im:history` and `chat:write`, subscribe to `message.im` and allow messages in App Home. Install or reinstall the app in the workspace and enter its App-Level Token and Bot User OAuth Token.

When launched from the Dock or at login, Queen does not inherit proxy environment variables set only in your terminal, so channels that rely on them may fail to connect.

Each channel has its own conversation. Queen adapts replies and attachments to the platform. Work started on the desktop stays there even when you open a channel conversation. Checking progress or adding instructions elsewhere keeps the original delivery destination. When you quote a work notification, Queen looks up its platform message ID. In Slack, reply in the notification’s thread. Name the work if the quote cannot be matched. Complete local approvals on the computer that requires them.

**Answering background work questions in DMs.** When a report needs a format, for example, Queen lists every option. Use the buttons in Feishu, Telegram, Slack or Discord. You can also quote the question and reply with its option number, or reply in the message thread on Slack. On QQBot, quote the question and reply with a number. On Weixin Bot, reply with the option text. You can add details in your own words. Buttons expire when the question is answered or the work stops.

For Feishu, subscribe to [card interactions](https://open.feishu.cn/document/feishu-cards/card-callback-communication) (`card.action.trigger`) over the long connection under Events and callbacks. Enable Interactivity with Socket Mode for Slack. Discord receives interactions through the Gateway. If a button does not respond, reply in text. When the worker reports milestones, these four channels update one progress message. Final results and files arrive separately.

**Receiving images and files.** Queen can send files to your Telegram, Feishu, Discord and Slack DMs. For example, ask Queen to draw a sunset on Telegram to see the photo in chat. Quote the photo and ask for the original to receive that exact version as a file. For Feishu, add the `im:resource` upload permission and publish the updated app. For Slack, grant the bot `files:write` and reinstall the app. Weixin Bot and QQBot receive text replies. Check Outputs in Queen on the desktop for files on these platforms or when an upload is rejected. If delivery is uncertain, check the chat before requesting another copy.

For images, files and voice messages, the bot asks you to send text. If your Weixin login expires, revoke the binding and scan again.

The channel page shows pending, uncertain and failed deliveries. On token acquisition failure or rate limiting, Queen retries in order up to seven times over about seven minutes by default. For an uncertain delivery, check your chat first. Queen does not resend automatically. Revoking a binding stops incoming messages and cancels unsent reports. Queen keeps the conversation and work history. Binding again starts a new conversation.

On the host, use `queen channels` for status, `queen channels bind <platform>` to connect and `queen channels revoke <platform>` to disconnect. Enter secrets at the prompt. Keep them out of commands and chat.

### Use Queen in a group

[Bind your own account in a private chat](#connect-a-private-chat) on the same platform. If already bound, add the permissions and events below. Weixin Bot supports private chats only.

**Feishu.** Grant the app `im:message.group_at_msg:readonly` to [receive mentions](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive). Keep the `im.message.receive_v1` long connection subscription. You can leave access to all group messages off. Add `im:chat.members:bot_access` and `im:chat:read`. Subscribe to `im.chat.member.bot.deleted_v1` for [bot removal](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-member-bot/events/deleted) and `im.chat.disbanded_v1` for [group disbanding](https://open.feishu.cn/document/server-docs/group/chat/events/disbanded). Publish the updated app.

**QQ groups.** Enable group messaging for the same bot on the QQ platform. Add the group to the sandbox test list if applicable. Keep WebSocket access. Private messages and [group mentions](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_at_message_create.html) share `GROUP_AND_C2C_EVENT`. Leave full group message access off.

If mentioning your QQ bot with **启用** gets no response, your group member ID may differ from your private ID. DM the bot **启用群**, then mention it in the intended group with **启用** followed by a space and the eight-character code. The code is case-insensitive, valid once within ten minutes and invalidated by five mistakes or a new code. That member ID identifies you only in that group until you disable it, remove the bot or revoke the binding.

Queen follows the [standard group limit](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html) of five replies per message in 60 minutes and reserves the last minute. It warns the group when work starts. Once the time or reply limit is reached, only you receive the conclusion by DM.

**Telegram.** Use @BotFather’s `/setjoingroups` to allow groups and keep [Group Privacy](https://core.telegram.org/bots/features#privacy-mode) enabled with `/setprivacy`. Invite the bot as a regular member with permission to send messages. Keep the existing token. Send `/queen@YourBot 启用` using the actual bot username. Use the same prefix for questions or reply directly to the bot. Ordinary mentions work when delivered by Telegram. A reply without a mention cannot enable or disable a group. Replies in a regular supergroup share its history. Forum topics each have their own history. When the group upgrades to a supergroup, Queen keeps its conversation and pending requests and sends outstanding conclusions to the new group.

**Discord.** Grant the bound bot [View Channel, Send Messages and Read Message History](https://docs.discord.com/developers/topics/permissions) in the target channel. Quoted replies require Read Message History. Posts and threads also need Send Messages in Threads. Invite the bot to private threads. Queen subscribes to guild and channel events automatically. [Direct mentions](https://docs.discord.com/developers/events/gateway#message-content-intent) work without the privileged Message Content or Server Members intents. Enable each channel separately. A mention in any forum post can enable that forum. Each post or thread has its own history. Regular replies stay in the channel conversation. Include an explicit mention in the reply text. Discord creates a role with the same name as the bot. Select the bot itself when you @mention it. Mentioning the role will not reach the bot.

**Slack.** Keep Socket Mode, the DM subscription and `chat:write` on the existing app. Add `app_mentions:read` and [`app_mention`](https://docs.slack.dev/reference/events/app_mention/). Add `channels:read`, `groups:read` and [`users:read`](https://docs.slack.dev/reference/methods/users.info/) so assignment notifications can show the channel and sender names. Subscribe to [`member_left_channel`](https://docs.slack.dev/reference/events/member_left_channel/), `channel_deleted` and `group_deleted`. Reinstall the app in the same workspace and invite it to each target channel. Full channel message subscriptions are unnecessary. Enable each channel separately. Each top-level mention starts a separate [thread](https://docs.slack.dev/messaging/retrieving-messages/). Queen posts enable and disable confirmations, answers and work conclusions in the corresponding thread. Mention the bot again in the same thread to continue with the previous questions and answers.

**Enabling and disabling.** Invite the bot. From your bound account, select the bot from the group's @ menu and send **启用** (enable). Only you can enable or disable it. Mention it with **停用** (disable) to stop. Disabling, removing the bot, disbanding the group or revoking the binding clears the affected group conversations and pending requests. Assigned work remains available on the desktop.

**Questions.** Mention Queen directly in a text message. Feishu also accepts rich text. It ignores @all, bots and messages in groups you have not enabled. Each group and topic remembers only questions addressed to Queen and its replies. The group model has no tools or access to personal memory, private conversations, other groups or other topics, even when you ask. These questions use your model quota. Each group can have one active question and five waiting.

**Assignments.** Mention the bot to assign work directly. You can name a project in your message. Queen tells you privately if the node cannot open an isolated session. If another member requests work, Queen sends you a DM with the group, sender and original request. Platform IDs stand in for unavailable names. **Reply directly to that DM with just 同意** (agree). Use the notification’s thread in Slack and a quoted reply on other platforms. No reply means no action. You can also reply **不同意** (decline). Approval in the group has no effect. If you send **同意** on its own, Queen reminds you to reply to the original notification only when its latest DM is a pending group request.

**Selecting a project.** When the target is unclear, Queen keeps the request and sends you a list of online projects privately. Reply directly to the list with the project name. For duplicate names, use **computer name / project name**. Reply **刷新** (refresh) after a computer comes online. In Slack, send these replies in the project list’s thread. Each group remembers your last choice until disabled, removed, disbanded or unbound. The request DM shows the intended destination when known. Naming a different project in the current message takes precedence.

Queen replies in the original group and topic when work ends. Tasks you assign can return one to three public sentences of up to 200 characters in total. Paths, URLs or code blocks trigger a fixed status reply. Member requests always receive a fixed phrase. Progress, files and questions stay in your private chat and on the desktop. Complete local confirmations on the relevant computer.

Quotes, forwards and earlier turns are attributed external material. When you quote a message, Queen first uses content already received in the same topic. If the Feishu app already has permission to [retrieve a specific message](https://open.feishu.cn/document/server-docs/im-v1/message/get), Queen can also check that message and text in a merged forward. If the original is unavailable, Queen marks the gap. Include the relevant details when mentioning the bot.

### Receive GitHub notifications

Set `FORMICAND_AGENT_GITHUB_CLIENT_ID` in the Queen service's startup environment to the Client ID of a GitHub App with device flow enabled. Grant the app read access to Metadata, Issues, Pull requests and Checks. You do not need to enter a token or client secret. Optionally set `FORMICAND_AGENT_GITHUB_APP_SLUG` to the app name following `/apps/` in its GitHub URL. This adds **Install on GitHub** when the repository list is empty.

1. Open **Settings → Queen → Channels** or the **Channels** tab in Queen’s own window. Expand **GitHub** and choose **Sign in to GitHub**. Enter the code from the window only at `github.com/login/device`. Check the app and its permissions before authorizing it.
2. Select a repository. If the list is empty, confirm that the app is installed on the repository and that you have access, then refresh the list. [Authorizing an app and installing it are separate steps](https://docs.github.com/en/apps/using-github-apps/authorizing-github-apps).
3. For notifications alone, choose **Receive notifications**. To assign work automatically, link a Formicand project on an online computer, check **Automatically assign eligible bugs and fix PRs**, then choose **Receive notifications and assign automatically**. Existing links from versions without this option keep receiving notifications only. To pause automatic assignments for one repository, clear its checkbox and save the link. You can do this while the computer is offline.

Before selecting a private repository, check which model and private chats you use with Queen. Queen sends the title, body and PR diff to the configured model for assessment. The desktop **GitHub** conversation and all bound private chats receive the repository name, number, title, author, link and assessment summary.

Queen polls every minute by default and respects GitHub rate limits. It assesses new and reopened items and PRs with new commits. Comments, closures and merges trigger notifications only. Label or assignee changes alone stay silent.

#### Public webhooks (optional)

Keep polling if you have no public HTTPS endpoint. GitHub sends events for **all selected repositories** to the address you enter. They can include private issue bodies and comments. Use an endpoint you control and a forwarding service you trust.

1. Grant the GitHub App [read and write access to repository Webhooks](https://docs.github.com/en/rest/repos/webhooks#create-a-repository-webhook). If access is denied, ask an installation administrator to approve the new permissions in the [app installation settings](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps). Your account must also be able to manage hooks for the repository.
2. Use an HTTPS reverse proxy or tunnel on Queen's computer to forward only `POST /github/webhook` to `http://127.0.0.1:47823/github/webhook`. Preserve the headers and raw request body. To change a busy port, set `FORMICAND_AGENT_GITHUB_WEBHOOK_PORT` before starting the Queen service. Use the port shown in the window.
3. Open **Channels → GitHub → Public webhooks**, enter an address such as `https://hooks.example.com` and choose **Enable**. Queen creates a hook per selected repository. It switches to push delivery after receiving a correctly signed test within 30 seconds. On timeout it removes the new hook and keeps polling every minute. Check forwarding and permissions, then choose **Test again**.

Queen uses only the item number to fetch fresh details from GitHub. It polls every 15 minutes to catch missed events and still reviews pending PR checks every minute. Queen tests delivery every five minutes, explains any outage, polls every minute until delivery recovers and switches back automatically. If your address changes, enter the new one and choose **Save and test**.

**Disable** keeps subscriptions and switches back to polling. Changing the address, disabling push, unsubscribing or disconnecting GitHub removes the corresponding hooks created by Queen. If removal fails, Queen remembers the hook ID for that account and retries once at startup and each time you save push settings. After disconnecting, sign back in with the same account to resume cleanup. The warning disappears when GitHub confirms deletion or reports the hook absent. To remove it manually, open the repository's **Settings → Webhooks** and check the ID shown in Queen. If Queen never received an ID, remove a hook only if you can confirm Queen created it.

#### Assigning GitHub work

**Automatic assignments** apply only to submissions by repository owners, members and collaborators. Queen assigns up to five items automatically per repository per local calendar day and skips work already in progress.

- A bug report needs enough detail to try to reproduce it. Starting the app and running commands from the project's documentation are ordinary reproduction steps. If Maestro cannot reproduce the bug, it stops and reports back.
- A fix-only PR needs a complete diff. If GitHub checks are the only outstanding requirement, Queen notifies you, checks again every minute and resumes after a restart. Once all checks finish with success, skipped or neutral results, Queen assigns the work and sends a follow-up notification. If there are still no checks five minutes after the commit, Queen treats the repository as having no checks and asks Maestro to verify locally. A failed check or a 24-hour wait ends monitoring and triggers a notification.
- Queen leaves submissions by other authors, feature or mixed changes, incomplete reports, risky items and PRs touching automation, dependencies, installation, authentication, permissions or release configuration for your decision.

**Replying `fix` approves work on that item.** Quote a GitHub notification in a bound private chat and reply `fix` or `修`. In Slack, send that reply in the notification’s thread. You can also send `fix #42` in a private chat or the desktop **GitHub** conversation. Use `fix owner/repo#42` if multiple repositories use that number. Queen asks for clarification if the quote and number disagree. A private message like `fix` without a GitHub quote or a matching item number stays in the ordinary conversation.

You can approve items with incomplete diffs, failing checks or other risks. Queen passes those cautions to Maestro. Approving an outside author's PR allows local verification of that commit. If Queen could not assess the item earlier, it tries once more and tells you if the assessment still fails.

Queen rechecks the item and commit before assigning work. Approval does not carry over to closed, merged or changed items. If the computer is offline, requires an upgrade or lacks a project link, reply again once it is ready.

Maestro works in a separate session and stops before merging. Queen does not automatically merge, push, post replies or close items on GitHub.

Queen stores and renews credentials locally. Queen retries temporary network or storage failures. If the refresh token expires or GitHub rejects it, sign in again with the same account. Select a repository to save a different project or stop its notifications. **Disconnect GitHub** clears the local credentials, repository selections and pending notifications. Conversation history stays available. To revoke authorization, use the application settings on GitHub.

### Follow background work

In the main conversation, ask Queen to compare three coding assistants in the background and write a report. You can keep chatting or switch to another topic. Questions and results for the report go back to the main conversation. You can answer there, ask Queen to read a specific version of the report, or use it as input for another assignment.

- **Check progress**. Open the right panel. **Activity** lists work that Queen handles herself and work she sends to Maestro on your computers. Select **All conversations** to filter by the original topic, or search by work or file name.
- **Answer a question**. Open an item under **Waiting for you**, then select or type an answer for each question. For optional Maestro questions, you can choose **Skip this question**. Choose **Send reply** when ready. If two devices answer the same question, the first valid reply counts. Handle credentials and authorizations in the session on the computer doing the work.
- **Add instructions or stop**. Choose **Add instructions** and ask for a Linux comparison. Your chat draft stays in place. Unsent replies and follow-ups are saved on this device. Reopen the work after a restart to finish writing. To stop just this run, open the menu at the top of the details pane and choose **Stop this run**. Completed steps and delivered versions are kept.
- **Read or resume**. Select a delivered file in **Files** or in the conversation to preview or download that version. **View latest** opens the matching file by name. If the file was renamed or multiple files share the name, choose a file in the work details. Use **Continue this work** to add a new request. **Version history** keeps earlier results. Files created directly in an ordinary chat stay with that conversation.

An offline computer shows its last known progress. Queen resumes interrupted file transfers when the computer reconnects. If a source file is missing, restore it and select **Retrieve files again**. If delivery of a follow-up is uncertain, choose **Check status** and use **Retry this message** if needed. If the original conversation was unavailable, **Retry delivery** sends the saved result there.

<details>
<summary>What happens to choices in an interactive reply?</summary>

Sliders, charts and drawings can update each other while a reply is still arriving. You can submit a choice once the block is complete. While Queen is busy the choice is queued. Once she starts processing it, your selection stays visible if you reopen the conversation or switch computers. If Queen shuts down before starting, you can choose again after reconnecting. Custom JSX demonstrations run in a local sandbox and keep their results on the current page.

</details>

### Install Queen

Run Queen on a computer you leave on, then connect the others to it from Formicand.

- **macOS** — Drag `Formicand Queen.app` from the Formicand DMG to Applications as well.
- **Windows** — Download the installer from the "Queen" column of the release page. Open it and choose **Install**, then **Pair a device** when it finishes. If you need Formicand as well, the "二合一" (2-in-1) installer sets up both. Both are selected at first; click one to leave it out.
- **Linux or a machine without a desktop** — Use the [install command](#install-queen-with-a-command).

### Connect on this computer

1. Start Queen and open Formicand under the same operating system account. In the sidebar, select **Connect Queen → Queen on this computer → Connect**. Local connections need neither a pairing code nor Tailscale.
2. Go to **Settings → Queen → Models**. Choose a provider and model, select **Test connection**, then **Save**. Queen has its own model settings.
3. Open Queen in the sidebar and check the model beside the input box. Drop in a file, paste a screenshot or ask Queen to read a webpage.

### Connect from another computer

Install Formicand on each computer first. For a server without a desktop, use the [server edition](#install-on-a-server-without-a-desktop).

1. Join both computers to the same [Tailscale](https://tailscale.com/download) network. On the computer running Queen, open the pairing window or run `queen pair` and leave the terminal open.
2. On the other computer, select **Connect Queen → Use a pairing code for another computer**. Paste the full code and select **Pair**.
3. Compare the host fingerprints across both screens, then the device fingerprints. Approve the request on the host. Computer tabs appear in the sidebar once more than one computer is connected to the same Queen.

**Queen works with files, runs commands, browses and calls models on its host.** For example, `localhost` in a model endpoint refers to that computer. The connection is end-to-end encrypted. Revoke access in **Settings → Queen → Devices**.

<details>
<summary>Pairing codes, ports and sending files to Queen</summary>

- **Pairing codes** expire after five minutes and work once. They prefer a Tailscale IPv4 address. Check MagicDNS only if the code uses a hostname that fails to resolve.
- **Port.** Queen listens on port `47821` by default. Set `FORMICAND_AGENT_LINK_PORT` on the host to change it.
- **Uploading copies.** Choosing or dropping a file starts uploading a copy. Each message accepts up to 10 files of up to 20 MiB each. If you hold `Option` or `Alt` while dropping a file on a remote Queen, the transfer waits for you to click **Upload a copy**.
- **Referencing files.** Use `@` to reference items in Queen’s working folder. References to local originals are available only when the desktop verifies that Queen runs on this computer.

</details>

### Send work to a computer, or switch to it

Open Formicand on the target computer, connect a model and add the project there. Use version 0.2.0 or later for Queen and every computer.

#### Ask Queen to send work

Name the computer, the project and the result you want. For example, you might be reading a report on your workstation while the repository is on your laptop.

> Add offline search to Atlas on my MacBook Pro. Check that P95 stays below 100 ms for 10,000 saved places. Get an independent review and wait before merging.

For several computers, specify what each should do and which steps depend on others. For example, “Test offline search on the same Atlas version on Mac and Windows, then summarize the differences.” Queen can send independent jobs in parallel. If a later step needs an earlier result, Queen checks the version and whether the next computer can access it.

Maestro uses the target computer’s models, skills and project rules. By default, work stops when the change is ready to merge. Tell Queen if you want to revise, stop or merge it. She’ll let you know in the conversation where you assigned the job when it finishes or needs input. In **Settings → Queen → Devices**, rename a computer or set its separate limits for new jobs and follow-ups.

**Work triggered by external material** includes the platform, author and source location. Each job starts in a fresh Maestro conversation on the target computer. Follow-ups stay in that conversation. History tools can only search and read that conversation. The memory tool can only list and read user and project memories. Later jobs cannot reuse the conversation. If the computer cannot confirm support for this isolation, Queen sends you a notice and leaves the job unassigned. Check the connection and update Formicand on that computer.

#### Switch computers yourself

With one computer, the **Work** sidebar shows your projects directly. When you connect another computer, tabs appear above the project list. Select a tab to switch computers. With the sidebar collapsed, select **Computers**, then a computer and a session.

- Projects, sessions, models, skills and memory belong to the **selected computer**. Settings shows its name. For remote sessions, upload a copy of each attachment. You can only reference a local original when working on that computer.
- Appearance, language, notification sounds and Queen settings stay with the **current window**. Select your own computer’s tab to return.

Queen needs to be online to send work. Paired computers connect directly, so you can still switch while Queen is offline. Keep the target computer online with Formicand running. Direct connections use port `47822` by default. You can change it with `FORMICAND_COMPUTER_PORT`. If the connection fails, check the firewall on the target computer.

### Track work across computers

**Work** shows the selected computer’s projects. **Observe** brings together tasks from all online computers, even as you switch between them. In the example below, the Studio PC is waiting for a decision about a poster. Select **Reply** to open that session on the Studio PC.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/screenshots/observe-en-dark.webp">
    <img src="../assets/screenshots/observe-en-light.webp" width="100%" alt="Observe lists three running tasks across a MacBook Pro and a Studio PC. The Reply button opens a session waiting for an answer on the Studio PC.">
  </picture>
</p>

Choose a computer or project under **Observation scope** to narrow the view. Open **Requirements** for development and merge history, or **Runs** for active tasks. Offline computers show only their connection status.

## Browser side panel

To research offline maps for Atlas, open the API docs for two providers in Chrome or Edge. Select both tabs in the [Formicand extension](https://chromewebstore.google.com/detail/formicand/ehfbjpbijognohneppdfbplkcmceimif) and ask a question.

> What limits does each provider place on offline caching? Cite the passage that supports each conclusion.

Formicand saves the readable text already loaded in each page’s main document. For long pages, Maestro can search the saved text or read it in sections through the last passage. Use **Select** to share just the highlighted passage.

Each tab remembers its own chat. Switching tabs or choosing another chat on the desktop leaves the task running. Return to see the reply stream in. Expand the progress line to see individual actions and any failed calls. Scroll up to read earlier messages and return to the bottom to follow new text.

In the side panel, hover over a citation number to preview the excerpt. Click the number to locate the passage on the page. Expand **Sources** below the reply to see all the excerpts. The [side panel guide](README.md#browser-side-panel) covers keyboard controls, continuing on the desktop, installation, models and attachments.

## Command-line installation

You can run Queen and the Formicand server edition on the same machine. **Queen** hosts your conversation and distributes work. **The server edition** runs tasks in your project directories. Both support Linux (x64 and arm64), Macs with Apple silicon and Windows (x64). Run the installers as your regular user without administrator privileges.

### Install Queen with a command

If you already installed `Formicand Queen.app` or installed Queen with a Windows installer, use the included `queen` command. On macOS it’s at `~/.local/bin/queen`.

Linux and Mac ([script](../../scripts/agent-install.sh)):

```sh
curl -fsSL https://raw.githubusercontent.com/suntianc/formicand/main/scripts/agent-install.sh | sh
```

Windows, in PowerShell ([script](../../scripts/agent-install.ps1)):

```powershell
irm https://raw.githubusercontent.com/suntianc/formicand/main/scripts/agent-install.ps1 | iex
```

The script downloads and verifies the package, registers a service that starts at login and asks about models, web search and pairing. You can skip setup and run `queen setup` later. Run the installer again to upgrade. The command-line version has no menu bar icon or pairing window. On macOS and Windows it cannot operate desktop windows.

<details>
<summary>Queen commands and startup troubleshooting</summary>

Run these commands on the Queen host. A running Queen picks up changes immediately.

| Command                                  | Purpose                                                   |
| ---------------------------------------- | --------------------------------------------------------- |
| `queen model`                            | Enter an endpoint and key, pick a model, test it and save |
| `queen search`                           | Choose web search services and enter their keys           |
| `queen profile edit`, `queen memory`     | Edit instructions and manage memories                     |
| `queen pair`, `queen devices`            | Pair a computer; list, rename or remove devices           |
| `queen config`, `queen doctor`           | List settings or diagnose configuration issues            |
| `queen start`, `stop`, `restart`, `logs` | Control the background service and read its log           |

After installation or an upgrade, `queen setup` waits for the background service before reading settings. If the service is still starting after a minute, the command exits with code 1 and leaves the installation in place. Check `queen logs` and run `queen setup` again once the service is ready.

Run `queen` on its own to list all commands. If `queen` is not found, add `~/.local/bin` to `PATH` on Linux and Mac, or open a new terminal on Windows. On Linux without a `systemd` user service, run `queen serve` and keep the process running. To operate Linux desktop windows, Queen also needs a graphical session and `computer-use-linux` on `PATH`.

</details>

### Install on a server without a desktop

The server edition accepts jobs from Queen and lets you work on the server from your desktop app. It cannot control other computers. The desktop and server editions share `~/.formicand`, so install only one of them per computer. Install Git and your project’s toolchain on the server first.

Linux and Mac ([script](../../scripts/server-install.sh)):

```sh
curl -fsSL https://raw.githubusercontent.com/suntianc/formicand/main/scripts/server-install.sh | sh
```

Windows, in PowerShell ([script](../../scripts/server-install.ps1)):

```powershell
irm https://raw.githubusercontent.com/suntianc/formicand/main/scripts/server-install.ps1 | iex
```

1. If Queen runs on the server under the same account, it connects without a code. For separate machines, join both to the same Tailscale network.
2. When the installer asks for a code, run `queen pair` on the Queen host. Paste the code into the server terminal, then compare fingerprints and approve the request on the host. If you skipped pairing during installation, run `formicand pair` on the server.
3. Switch to the server in your desktop app. Add a model under **Settings → Models**. To add a project, enter its full path on the server or clone it from a Git URL.

<details>
<summary>Server commands</summary>

| Command                                      | Purpose                                               |
| -------------------------------------------- | ----------------------------------------------------- |
| `formicand status`                           | See whether it is running and connected to Queen      |
| `formicand pair`, `unpair`                   | Connect to Queen, or end the pairing                  |
| `formicand start`, `stop`, `restart`, `logs` | Control the background service and read its log       |
| `formicand update`                           | Upgrade now or let the service update when idle       |
| `formicand uninstall`                        | Remove the service and program while keeping the data |

</details>

## Configuration

### Models and roles

The workspace supports Chat Completions, Responses and Anthropic Messages. For a local model, start its server and make sure the computer running the backend can reach it.

<details>
<summary>Using the official OpenAI API, or reaching a spending limit</summary>

Choose Responses for the official OpenAI API. For GPT-5.4 and later at `https://api.openai.com/v1`, Formicand sends requests with tools through Responses to keep your reasoning effort, even if you selected Chat Completions. Click **Retry** to resume an affected conversation.

If you reach a spend limit, the error tells you whether it applies to the API key, project or organization. Check that limit in your provider’s dashboard. Once it resets or is raised, click **Retry** in the original conversation.

</details>

| What to change                                        | Where to change it                                                                                                                                                   |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model and reasoning effort for this session           | Click the model beside the input box. The next turn uses your selection. Other sessions keep theirs.                                                                 |
| Default models for all projects                       | In **Settings → Models → Default models**, click the model beside a role. Maestro, Executor, Reviewer and custom agents can all use local programs or API providers. |
| Models, skills, MCP services and instructions by role | Open **Settings → Agent**. Project overrides take precedence over global settings for each field.                                                                    |
| Prompt polishing, automatic titles and summaries      | API sessions use the current model by default. For local programs, choose an API model under **Settings → Models → Default models → Utility model**.                 |
| Appearance and language                               | In **Settings → General**, choose System, Light, Dark, Ecosia or Yuna and switch between English and Simplified Chinese.                                             |
| Font size                                             | In **Settings → General**, drag the slider to preview text from 90% to 150%. Release to apply it on this device. The default is 100%.                                |
| Notification sounds                                   | In **Settings → General**, mute the workspace and Queen together. Sounds are on by default. Unread indicators and system notifications stay on.                      |

<details>
<summary>Which messages play a sound?</summary>

The workspace and Queen share three sounds for completed work, questions waiting for your answer and failures. Background Git clones use the completion and failure sounds too. Queen has three more sounds for replies, external notifications such as GitHub alerts and requests to approve skill or MCP changes.

The session or topic you are viewing stays quiet while the window has focus. If you switch topics, you can still hear new replies from the previous one. Opening history, archiving a topic or stopping a turn does not play a sound.

</details>

<details>
<summary>Switch models and reasoning effort</summary>

Click the model at the lower right of the composer. The picker opens at your current model. Choose a local program or API provider on the left and a model on the right, or search by model name, ID or source. Each search result shows its source. **Recently used** stores up to eight choices on this device for each connected computer. Pick one to restore its source, model and effort together. Each source and model pair keeps its latest choice. Unavailable choices are hidden.

Click or drag the slider to change reasoning effort. When switching models, a manual choice moves to the nearest supported level. The slider is hidden when the model has one level or no adjustable effort. Changes take effect immediately and the picker stays open. Use Tab to move between controls, the arrow keys to navigate, Enter to select and Esc to close.

If a model request fails, you can switch models in the composer before clicking **Retry** in the error message. Maestro resumes the failed step with the provider, model and reasoning effort selected when you click. Unsent text and attachments stay in your draft. If the task still requires images, choose a model that supports them. Text-only models receive a placeholder for each image.

**Default models** saves changes to the model and effort immediately. Choose the inherited option to reset a role. For project overrides, open **Settings → Agent → Manage agents → Project**, select a project, edit the role and click **Save**.

</details>

<details>
<summary>Manage local programs and API providers</summary>

In **Settings → Models**, choose Claude (Claude Code), Codex or Antigravity (`agy`) on the left. Switching computers shows the programs on the selected computer. Claude Code requires version 2.1.326 or later.

Maestro can still use workspace tools, delegate work and receive reports. It resumes a matching local session on the next turn. When you switch programs or models, Formicand uses the current conversation to bring the new model up to date. If a program is unavailable, check the reason shown. You can sign in again, wait for quota to reset or select another model.

- Choose **Sign in via terminal** or **Installation guide** as needed, then **… → Check again**. When the program reports usage, you can see the percentage used and any reset times. The bar changes color above 80%. When Antigravity reports multiple quota groups, the model picker shows the selected model’s group. The program details show all groups.
- Use the switch at the top to enable or disable a program. Each model has a **Default effort** and a **Show** switch. Turn off **Show** to hide it from the picker. Choose **… → Change program path** to enter an absolute executable path or return to **Detect automatically**.
- The program’s **Default permissions** apply unless a role overrides them. With **Automatic**, Maestro uses Formicand tools to run commands and edit files. **Full access** lets the program perform these operations directly in the original project. In a Direct draft or development checkout, both modes use Formicand tools to check where changes are written.
- Local skills and MCP servers are enabled by default. When you change this setting, Formicand checks the program again in the background. You can keep editing its settings during the check.
- Claude subscribers can turn on **Run under the Formicand name**. It is off by default and unavailable with API key sign-in. Click the info icon for details.

Under **API providers**, search by provider or model, or filter for disabled providers. Open a provider to switch it on or off. Click **Edit** to change the connection and save. Choose **Fetch models** or **Add manually** beside the model list. For long lists, show all models or search directly.

Open **Settings** beside a model to see **Model settings**. Hover over **Auto** to see where a value came from. Formicand checks the provider’s model list first and fills gaps from the local [models.dev](https://models.dev) catalog. For matching IDs at other providers, it uses only reasoning support and levels. Offline, it uses a cached or bundled copy.

Automatic output is capped at the lowest of the model’s maximum, half the context window and 65,536 tokens. A model with a 64,000-token window and a 60,000-token output limit gets 32,000 tokens on Auto. Manual limits and switches you turned off stay as set. If the provider lists reasoning levels, you can select a subset. Choose **Restore all to auto** and save to follow model updates again. Updates apply to the next Maestro or Queen turn and to newly started sub-agents.

Expand **Token prices** in **Model settings** to see the source and USD rate per million tokens for input, output, cache reads and cache writes. For a gateway, enter only the rates that differ. Enter `0` for a free rate, or clear a field and save to restore automatic pricing. Estimates use base rates and skip fields marked **No quote**. Check the provider’s bill for actual charges. Queen uses prices from its own connection.

In **Fetch models**, you can search or filter by **Reasoning** or **Images**. **Select all** checks every model in the current results that you haven’t added yet. Click it again to clear those selections. Models you selected outside the current results stay selected and are included when you click **Add models**.

</details>

<details>
<summary>Manage agents, role defaults, skills and MCP</summary>

**Settings → Agent** opens on Maestro. Choose **Manage agents**, then pick a global or project role. The icon on the right identifies its model source. Click the model to choose a model and reasoning effort together. A project override shows the global choice alongside it. Use **Follows global** to restore just the model and effort, then click **Save**. **Follow global for all** clears all project overrides for this role.

A custom agent can follow Executor for write access or Reviewer for read-only access. The field shows the actual model. If the role changes programs, the tools and run permissions update with it. A local program uses its own file and command tools. You can also select `browse_workspace`, `search` and `visit`. Switching back to an API provider restores the tool list with your selections. Read-only rules and explicit tool limits still apply.

You can ask Maestro to list available local programs and models, then create or update an agent. Click the model on the conversation card to change it. Confirm to save the selection shown on the card. Rejecting the proposal or sending feedback leaves the definition unchanged.

Choose **Sign in** if prompted. When a limit is reached, wait for the displayed reset time or choose **Switch model**. Choose **Reselect** if a model has been removed. The conversation shows why an assignment was refused. The sidebar and assignment row use an icon for the model. Select the subagent to [inspect its work](#inspect-a-subagents-work). **Observe** shows the local program and model name at launch.

Without a model assignment, Maestro uses the first model of the first enabled provider. Executor and Reviewer follow Maestro. New sessions prefer the most recent manual selection if it is still available.

Maestro starts with all skills and enabled MCP services. The built-in subagents start with the `domain-modeling`, `codebase-design` and `computer-use` skills and no MCP services. In the workspace, only Maestro can operate the browser and desktop.

Describe the outcome you want. For example, “Give me two homepage prototypes” calls for the prototype design skill. “Put the numbers below in a table” can be answered directly in chat.

Use “Always lead with the conclusion” for a preference across projects, or “In this project only, group weekly reports by module” for a project convention. When project memory is off, Maestro keeps project conventions out of user memory. “Use a table this time” applies only to the current task.

Manage [Queen’s skills and MCP servers](#manage-queens-skills-and-mcp-servers) separately. In a workspace, ask Maestro to add or remove skills and MCP services. Check the source and action in the approval card, and enter secrets in the dedicated fields. After changing skills, MCP, memory, web search settings (including keys) or the project's AGENTS.md, send `/reload` on its own in an existing workspace conversation. The changes take effect on the next turn.

</details>

<details>
<summary>Web search and image search</summary>

For a web search, Formicand sends your query to all enabled services at once and merges the results. [Exa](https://exa.ai), [Tavily](https://tavily.com), [Firecrawl](https://www.firecrawl.dev), [AnySearch](https://www.anysearch.com) and [Keenable](https://app.keenable.ai/) need no key and are on by default. [DeepSeek](https://api-docs.deepseek.com) needs its own key or the key of a DeepSeek model connection. When a service runs out of free requests for the day, it rests until midnight UTC. If your account runs out of credit, Formicand tries again an hour later. Pages are read on this computer first and handed to Firecrawl or another service only when that fails.

In **Settings → Tools → Web search → Configure**, you can turn services marked **Key from environment** on or off. Select the key icon to save a key that takes precedence. **Use environment key again** deletes the saved key for that service.

For **image search**, enable DeepSeek in **Settings → Tools → Web search → Configure**. For Queen, enable it separately in **Settings → Queen → Search**. Try “Find blue posters for urban photography exhibitions.” You can also upload an image or share a public image URL and ask “Find pictures of the same chair as the one on the left.”

Only DeepSeek receives image searches. It receives the entire image even if you specify a region. DeepSeek accepts JPEG, PNG, WebP and GIF (first frame), from 10 to 8192 pixels per side and up to 32 MiB per image. File uploads are limited to [25 MiB in Maestro](#file-preview) and [20 MiB in Queen](#connect-from-another-computer).

In the tool details, select a title to open the source page or **View image** to open the picture. [DeepSeek’s temporary links](https://api-docs.deepseek.com/guides/search/) expire after 7 days. Search again to refresh them.

</details>

<details>
<summary>Configuration files, environment variables and networking</summary>

### Configuration file

The desktop-managed backend uses `~/.formicand/model-config.json` by default. A standalone backend uses `FORMICAND_CONFIG` if set. Otherwise it reads the first file it finds, checking `.formicand/config.json` and `config.json` in the launch directory, then `config.json` in the data directory. See [config.example.json](../../config.example.json).

| Use                  | Fields or environment variables                                                               |
| -------------------- | --------------------------------------------------------------------------------------------- |
| Data, tasks and port | `FORMICAND_HOME`, `FORMICAND_WORKSPACE`, `FORMICAND_UI_PORT`                                  |
| Model and key        | `FORMICAND_API_BASE`, `FORMICAND_MODEL`, `FORMICAND_API_KEY`                                  |
| API format           | Set `FORMICAND_MODEL_API` to `openai-completions`, `openai-responses` or `anthropic-messages` |
| Token limits         | `contextWindow`, `mainMaxTokens`, `subagentMaxTokens`                                         |
| Time limits          | `mainIdleTimeoutMs` defaults to 1800000 ms and `commandTimeoutMs` to 1800000 ms               |

The optional `localPrograms` section stores separate settings for `claude`, `codex` and `antigravity`. Set `executablePath` to the absolute path of `claude`, `codex` or `agy`. Both `enabled` and `inheritUserConfig` default to true. Use `hiddenModels` to hide models and `modelEfforts` to select a default reasoning level by model ID. Only Claude supports `formicandEntrypoint`, which defaults to false. Sign in through each program and keep account details and tokens out of this file.

Maestro, Executor and Reviewer store `local:program#model-id` in `profileId`. Custom agents use `profile`. For built-in subagents, `localTools` controls the three additional tools. Omitting it enables all three and an empty array disables all three. For a custom agent, `tools` lists every allowed tool, including file and command tools. Set `runPermission` to `auto` (automatic handling) or `full` (full access). Project settings inherit each unspecified built-in role field from the global settings. When a role or custom agent omits the permission, it uses the program default, initially `auto`. The router and the utility model require an API provider.

Sign in to Claude Code, Codex or Antigravity on the backend computer and check the available models. For example, if Codex lists `gpt-5.4-mini`, set `"profileId": "local:codex#gpt-5.4-mini"` under `roleModels.host.main` for Maestro. If Claude offers `sonnet`, use `"profileId": "local:claude#sonnet"`. All three roles use the program’s sign-in and need no separate API key. Check the program and model in **Observe**. When `formicandEntrypoint` is enabled and a subscription is detected, Claude runs with the Formicand entrypoint.

Antigravity requires `agy` 1.5.1 or later. Run `agy acp --login` in a terminal, then check the program again in Settings. If it lists `gemini-4-neon`, you can use `"profileId": "local:antigravity#gemini-4-neon"`. Each check and each assignment gets a separate temporary directory. Formicand keeps the conversation for rework in the subagent's session directory.

With `inheritUserConfig` off, the project's `AGENTS.md` and `CLAUDE.md` remain accessible, along with skills and MCP servers assigned to the agent. Claude omits automatic attribution and session links from commits and pull requests. Codex disables personal MCP servers, plugins, apps, skills and custom instructions from `config.toml` and removes its standard co-author trailer before committing. Antigravity skips personal skills, MCP servers and global instructions and removes its standard co-author trailer before committing. With inheritance on, each program follows its own attribution settings.

With inheritance on, Codex keeps the names and settings of personal MCP servers. If an assigned server has the same name, Codex uses a session alias for it to keep commands and request headers separate. New assignments and rework respect existing trusted and untrusted project settings and leave the trust entries in `config.toml` unchanged.

When inheritance is off, Codex normally uses a temporary configuration directory with links to the local sign-in file and its lock. In this directory, a broken personal configuration does not block the assignment. Codex treats unreadable trust entries as missing. If you use only the system keychain or the operating system does not allow file symlinks, the subagent automatically uses the original `CODEX_HOME` and disables those personal settings for the session. In that case, Codex stores the session in its local directory. Global `AGENTS.md` or `AGENTS.override.md` instructions, model provider settings and network settings may still apply.

Automatic handling checks protected paths and other checkouts. Codex can access the network and write to the working directory, its Git metadata and the deliverables directory. Formicand answers approval requests automatically. Full access bypasses the sandbox and write checks for roles with editing rights. Use it only for trusted work. The built-in Codex Reviewer can run tests, create caches in its temporary checkout and write to the deliverables directory. It has no editing tools or write access to the original project or shared Git directory. Custom read-only agents remain read-only.

Antigravity ignores personal hooks. Automatic handling checks role permissions, file paths, command working directories and MCP tool visibility. Roles with both `read` and `bash` can list directories, search file contents and find files by name. Web searches and page reads use Formicand’s `search` and `visit` tools when both settings and role permissions allow them. The built-in Reviewer can run commands and generate test files in its review checkout. It cannot use file editing tools. If a denied operation ends the turn without a conclusion, Formicand asks the agent to skip the denied operation and continue in the same session, up to twice in a row. After a quota runs out, you can check again in Settings. Models in other quota pools remain available.

Both modes support guidance and pausing. Claude pauses before the next tool call. Codex and Antigravity interrupt the current turn and continue in the same session on resume. Antigravity waits for the turn and its background work to finish before sending guidance and peer messages one at a time. Codex subagents disable personal notifications and custom hooks and use the reasoning level selected for the assignment. Antigravity shows a notice after 15 seconds of waiting for a model response. When Codex or Antigravity retries, progress shows the reason when known, such as a busy model, a lost connection or a rate limit. Each reason appears once per series of retries. When a program is unavailable, Maestro receives the reason. If you reach a quota, try again after the reset time reported by the program. Rework resumes the original session. After switching programs, start a new assignment and include the key points from the previous one in its brief.

Web search falls back to these environment variables when a service has no saved key. Use `FORMICAND_EXA_API_KEY` (or `EXA_API_KEY`), `FORMICAND_TAVILY_API_KEY`, `FORMICAND_FIRECRAWL_API_KEY`, `FORMICAND_ANYSEARCH_API_KEY`, `FORMICAND_KEENABLE_API_KEY` and `FORMICAND_DEEPSEEK_SEARCH_API_KEY`. Setting `FORMICAND_WEB_SEARCH_SERVICES=exa,tavily` fixes the individual service switches. You can still change keys and the main switch. Set `webSearch.enabled` to `false` or use `FORMICAND_WEB_TOOLS=0` to disable search. The environment variables `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` override `httpProxy`, `httpsProxy` and `noProxy` respectively. Loopback traffic bypasses the proxy.

New work sent by Queen takes this computer's resident slots, three at a time by default. Going on with earlier work, such as an answer, a fix or a merge, takes the continuation slots, two by default. Each kind queues on its own, and work waiting for an answer holds no slot. Set the numbers with `"mainCapacity": { "resident": 2, "continuation": 1 }`, up to 32 for each pool; with `continuation` at 0 both share the resident slots. Other external Maestro sessions stay disabled until it is set and share the same slots.

</details>

## Updates and data

### Update

Go to **Settings → General → About** to check for updates or adjust automatic checks and downloads. macOS release builds, installed Windows builds and Linux AppImages can update from GitHub Releases, including prereleases. On macOS, run the copy in Applications. Click **Restart now** to check local tasks again. Paused tasks can stay paused once their current turn has finished. If work is still running, the app asks you to try again later. Update Queen separately in **Settings → Queen → Version**.

### Change where Windows installs it

When installing for the first time, click **Change** in the lower left of the setup window and pick a folder. If it is already installed, run the installer again, click **Change**, pick the new folder, then click **Move**. Settings, conversations and projects are not affected. Shortcuts point to the new place, and later updates install there. The combined installer moves Formicand and Queen together if both are installed.

Pick a folder on a local hard drive that does not need an administrator. Network locations, USB drives, `Program Files` and folders synced by OneDrive cannot be used, and the window says why. If a move does not finish, the app stays where it was. This moves only the program: your [data](#data-and-backup) stays in place. To move that, see [Change where your data is stored](#change-where-your-data-is-stored).

### Data and backup

Installing over an existing copy normally reuses its data. Before upgrading or moving computers, finish active tasks, stop processes writing to the data and back up each location. Include any custom directories and external databases.

| Contents                                                             | Default location                        |
| -------------------------------------------------------------------- | --------------------------------------- |
| Workspace settings, conversations, attachments, memory and worktrees | `~/.formicand/`                         |
| Queen conversations, devices, memory and settings                    | `~/.formicand-agent/` on the Queen host |
| Source code and project files                                        | The folder you selected or cloned into  |

The main app stores model and search keys in plaintext in `credentials.json` on the backend computer. File permissions restrict access. Protect your backups accordingly. You may need to re-enter keys held in the operating system’s credential store on a new computer.

For multi-computer setups, update Queen and Formicand on each computer. If you installed an early test build with the same version number, install the newer build manually. See the [beta.2 upgrade notes](../releases/0.1.0-beta.2.md#升级前) for older reviews (Chinese).

<details>
<summary>Free up space</summary>

**Settings → Storage** shows how much space your data takes and lists each conversation's work files by size. Work files are what Agents downloaded, installed or generated while working. **Clear** checks them first and asks you to confirm. Deleted files cannot be restored.

On desktop, **File cache on this computer** shows the space used by recent conversation pages, file previews and copies of remote files. After a restart, Formicand reuses a copy once the source confirms access and the current version. Unsent attachments, references to local originals and temporary tool images stay out of this disk cache. **Clear cache** frees space immediately. Open files stay visible, and your conversations, drafts, originals and downloads are preserved.

- Messages, run records, attachments and delivered files stay. Links in messages that point straight to work files stop working, and continuing the work may download some files again.
- You are warned if a code checkout among them has unsaved changes. Your project folder and its branches are not touched.
- Conversations that are running, queued or have background work cannot be cleared. Formicand never deletes these files on its own.

</details>

### Change where your data is stored

Wait for tasks to finish, go to **Settings → Storage**, click **Change** next to **Data location** and pick a folder. Confirm with **Move and reopen**. Formicand closes, shows the progress of the move and opens again by itself. The data goes in a `Formicand` folder in the place you picked, or straight into the folder you picked if it is empty. If you pick a whole disk, a `Formicand` folder is always created.

- Use an internal disk or an external hard drive. Network drives, USB sticks, folders synced by iCloud, OneDrive and the like, and disks without enough room cannot be used, and the page says why.
- An external drive has to be formatted as APFS or Mac OS Extended on a Mac, NTFS on Windows, or a format such as ext4 on Linux. Many drives are sold as exFAT, which does not work.
- If the power fails, something goes wrong or you stop the move, your data stays in its current location. The old copy is deleted only after Formicand has opened the new one. If it says the move has not finished, connect both disks and click **Retry**.
- A link to the new location stays in the old one. Do not delete it: Formicand finds your data through it.
- If your data is on an external drive that is not connected, Formicand says it cannot find the disk. Connect it and click **Retry**. The backend may still be running after you close the window, so wait for tasks to finish and eject the drive before unplugging it. Do not pull it out while the system says it is in use.

This moves only `~/.formicand/`, not your project folders or Queen's data. You can only do it on the computer that holds the data.

<details>
<summary>Archive or delete a project</summary>

Archiving hides the project and its conversations. Add the original folder again to restore them. Restore individually archived conversations in **Settings → Archived conversations**.

**Deleting a project permanently removes its conversations, requirement records, development worktrees and project memory.** Files in the original project folder stay in place. If a conversation or project still has undelivered drafts, you are asked first. Once you confirm, they are deleted and cannot be restored. To keep them, have Maestro deliver them first, or archive instead of deleting.

</details>

### Project data

Formicand stores project, requirement, review and merge records in `~/.formicand/runtime/project-data.sqlite` by default. Several computers can share one ledger by connecting to a shared backend. Task files, conversation contents and worktrees stay on the computer that runs the task. See the [data layout](../development.md#数据布局) (Chinese).

When you add a folder again, Formicand reuses the original project ID if it can verify ownership. If the folder is still linked to a project in another workspace, the dialog shows its name. Choose **Restore project** to reconnect its ledger, or choose another folder for a separate project. Existing conversation files stay in their original workspace.

<details>
<summary>Shared project data, backup and restore from a source checkout</summary>

To share project records across backends, configure `url` and `token` under `projectData.authority`. Run backups and restores on the backend that owns the data.

The following command backs up the project ledger only. In a built Formicand checkout, use the target backend’s startup configuration. Run `npm run data -- paths` to confirm the configuration and directories, then choose an unused backup filename.

```sh
npm run data -- backup --to ~/backups/project-data.json
```

**Restoring replaces the ledger for all projects in the target database. Changes made since the snapshot will be lost.** Check the snapshot and schema version. Stop all backends writing to that database and take a separate backup of its current state before running the restore.

```sh
npm run data -- restore --from ~/backups/project-data.json
```

**Moving from PostgreSQL to SQLite.** PostgreSQL is no longer supported from 0.2.0. If the configuration still selects it, the backend does not start and the original database is left unchanged.

1. Keep the original configuration and run the backup command above in a 0.1.0 checkout. The desktop app’s configuration file is `~/.formicand/model-config.json`. Point the `FORMICAND_CONFIG` environment variable to it before both backup and restore. The backup came from the right database only if the output shows `engine` as `postgres`.
2. Remove `engine` and `postgres` from `projectData` in the configuration file. If you selected it with environment variables, unset `FORMICAND_PROJECT_DATA_ENGINE` and `FORMICAND_PROJECT_DATA_URL`.
3. Run the restore command above in a 0.2.0 checkout, start Formicand and check your projects and requirements. Keep the original database until you have confirmed them.

</details>

## Built-in capabilities

Maestro can read and edit files, run commands, inspect and crop images, search conversation history, use personal and project memory, and load tools on demand. Subagents run in separate processes and can ask Maestro or one another questions.

- **Browser.** Both Formicand and Queen include Chromium for isolated sessions. If a click inside an embedded page has an uncertain outcome, the Agent looks at the page again before continuing. To work in a signed-in Chrome or Edge profile on macOS or Windows, install the [Formicand extension](https://chromewebstore.google.com/detail/formicand/ehfbjpbijognohneppdfbplkcmceimif). Ordinary actions use a background copy under your account. Sending a message or deleting data takes effect on the site.
- **[Browser side panel](#browser-side-panel).** Discuss pages and passages, check citations and continue the same conversation on the desktop.
- **Text models** can use semantic controls in windows and web pages. Screenshots and coordinate actions require image input.
- **Desktop.** Maestro can operate selected windows on macOS 14+ and Windows 10 (build 19041+) or 11 x64. The Linux desktop app includes isolated browsing. Queen can also operate Linux windows with [additional setup](#install-queen-with-a-command).

<details>
<summary>Reading the original tab, finding records and multi-step interactions</summary>

- **Reading the original tab.** With a compatible extension, Formicand can read visible main-frame text, a selection or a named ordinary draft field in place. No per-tab confirmation is needed after connection. This read leaves the tab untouched. A URL copy does not include unsaved edits. Results may reach the configured model and session records. See the [extension privacy policy](../browser-extension-privacy.md#english).
- **Finding records.** A compatible extension can search a working tab by row heading or by a named column, such as order number `00120`, and read the selected row’s text and controls. Lists and details page independently. Virtual lists cover only rendered records.
- **Multi-step interactions.** Maestro can fill several fields, read a named text field or single-select dropdown in the working tab and wait for the next control by full or partial name in a single script. Compatible extensions can wake a pending check when the working page changes. If a filtered view omitted a neighboring control, the script looks again once within the same scope. If the page still shows the old text or the button becomes disabled after a click, the script can refresh the observation once without clicking again.

</details>

The [built-in capabilities guide](README.md#built-in-capabilities) covers [browsers](README.md#browser), [native windows and permissions](README.md#native-windows), [QuickJS scripts](README.md#cua-scripts) and [recovery after interruption](README.md#resuming-after-an-interruption).

## Privacy

Formicand collects no telemetry. Apart from the requests listed below, the program sends information to other networked systems only when the user or the person installing or operating it explicitly asks it to.

- Your model provider receives the conversation, attachments or tool results needed for the task. Search, web visits and link previews can contact search services and destination sites, including requests for page titles and icons.
- Messages and selected attachments sent to a remote Queen go to her host. When you switch to a project on another computer, your messages and uploaded attachments go to that computer. See the [privacy policy for the browser extension](../browser-extension-privacy.md).
- Installed builds check for and download updates from GitHub Releases. The backend refreshes model information from [models.dev](https://models.dev) at most once a day.
- On Linux, Electron’s spell checker downloads dictionaries from Google. Windows and macOS use the system spell checker.
