# Turn a design into maintainable code

## Inspect the actual design

Start with `design_context({doc})`. Identify the requested boards and variants. Capture an overview, then detail crops of the important states. Read the hierarchy using `Get(id,{depth:2,resolveInstances:true,resolveVariables:true})` and check `GetVariables()`. Inspect the original component and local overrides where an instance differs. Request path geometry for icons or shapes only when useful. Note the frame widths, intended behaviour, fonts, styles and source assets.

Check the target project for its framework, existing components, typography, tokens, icons, test scripts and routing. Reuse those conventions. Translate the content and visual relationships into semantic regions. Preserve supplied assets and use an appropriate export format for vectors and photographs. Keep links, labels, values and controls live.

## Translate constraints

| Design observation                            | Typical implementation                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| A vertical group with insets and gaps         | A flex column with padding and gap                                      |
| Equal tracks carrying records                 | A grid with `minmax(0,1fr)` or a semantic table                         |
| One flexible child between fixed controls     | `flex:1 1 auto` and `min-width:0` on the flexible item                  |
| A clipped image with an important focal point | An explicit aspect ratio, `object-fit:cover` and tested object position |
| A badge over a picture                        | A relative picture wrapper and absolutely positioned badge              |
| Linked control states                         | Shared state and native controls, including keyboard support            |

For example, a search bar that leaves 16px between a fixed icon and a variable input should grow with the container. Use a flex row and keep the label accessible. Preserve a string's real line breaks only when the composition relies on them.

## Verify in context

Run the project's relevant checks and open the rendered route in the built-in browser. Compare a matched viewport, same fonts, content and state. Investigate the first different parent size before adjusting individual descendants. Test keyboard focus, long text, empty data and the primary action. Inspect adjacent routes that share edited components. See [website work](../code-website.md) for browser and comparison calls.
