# Images and editable artwork

## Decide what the image must prove

Preserve a supplied logo, a verified portrait and real product photographs where identity matters. Use original imagery for a new scene or illustration. Use native layers for text, controls, quantitative diagrams and those features someone will edit. Start the hardest picture when its frame exists. Continue with the surrounding layout and check the result before refining details.

Choose the medium and angle, the way light crosses the subject, what the crop reveals and where text needs quiet space. Keep these decisions consistent across the set. For a premium bicycle detail, request a close side view of a worn brass bell on a charcoal handlebar, soft window light from the left, shallow focus, a clear silhouette on the right, no lettering and an uncluttered left third. A second view can back away to reveal the rider with the same light and brass finish.

## Select a method

Check `design_context({})` for image services. Use `Assets()` for task images. Pass an asset path directly as a fill URL. Service calls need a configured provider and can use paid quota.

| Goal                          | Design script                                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New art                       | `Generate("ai",hero,prompt)` on an existing frame or shape                                                                                                                                          |
| Editable vector illustration  | `Generate("svg",art,prompt)` with an empty fixed-size frame. Use clear contours, limited tones and distinct negative spaces.                                                                        |
| A matching icon set           | `Generate("icons",[{nodeId:seed,subject:"seed"},{nodeId:leaf,subject:"leaf"}],"Single dark contour, round joins, generous counters")`. Use 1–9 distinct empty square frames with distinct subjects. |
| Documentary photo or fallback | `Generate("stock",hero,"bike workshop")`. Specify a fourth argument like `{provider:"pixabay"}` for a source listed by `Assets("info").services.stock`. Use concrete terms.                         |
| Trace an existing image       | `Generate("vectorize-image",art,"./drawing.png",{colors:5,detail:256})`. Match the aspect ratio of the source.                                                                                      |
| Isolate the subject           | `const image=Generate("remove-background","./bell.png")`                                                                                                                                            |
| Change its surroundings       | `const image=Generate("replace-background","./bell.png","Pale stone in diffused afternoon light")`                                                                                                  |

Allow up to 12 vector jobs and four image traces per batch. Leave the target frames empty and at their requested size until the artwork arrives. For background editing use a previously resolved embedded asset URL or a local task image. Apply the temporary URL immediately in the same batch with `Update(hero,{fill:{type:"image",url:image,mode:"contain"}})`. A provider with image editing support is required.

## Inspect before reuse

Check `images[].status` and `error` in the saved receipt. `mediaPending` counts requests still running. A failed replacement can leave the original colour or photo visible, so confirm the replacement succeeded. Check attribution and offline availability. For vector jobs, inspect `artwork` for the status, target nodes, method and paths. Correct the cause of a failed job before regenerating.

For an Images API failure, check `diagnostic` on the failed image, replacement or artwork. Report the specific `code` before the broader `type`. Include the safe `message` and `requestId` when troubleshooting. For a rate limit, respect `retryAfterSeconds` if supplied. A credit, spend or usage limit needs a billing or limits check. If the only evidence is HTTP 429, say the cause is unknown. Avoid repeated paid requests to diagnose it.

Repeating a stock search can return the same photo. Refine the subject, colour or composition, for example `"vinyl record warm orange red sleeve"`. When the generator is unavailable, choose an appropriate supplied picture, a stock image or a subject that can be demonstrated faithfully with the available tools. Avoid fabricating a documentary source. An editable trace can simplify curves, so inspect the paths at final size.

Capture the result inside its destination frame. Check the crop against the actual headline, the gaps inside a cutout, the colour of its edges over the final background and the object each annotation points to. Use the same approved artwork elsewhere to keep identity consistent. Recheck the exported file.
