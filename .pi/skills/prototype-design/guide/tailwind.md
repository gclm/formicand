# Express the design in Tailwind

## Use the project's scale

Check the installed Tailwind version, setup, shared classes and component library. Inspect `GetVariables()` and a representative resolved node for every role. Match semantic colours, spacing, radius, shadow, type and breakpoints to existing tokens. Account for the actual root text size. Reuse the project mechanism for a missing token that appears across components. An isolated dimension can use an arbitrary value when the existing scale would change the intent.

## Translate by behaviour

Use `flex flex-col` for a vertical flow and `flex items-center` for a centred row. A flexible label often needs `min-w-0 flex-1`. Keep essential actions at `shrink-0`. Use `grid grid-cols-1 md:grid-cols-2` when the content actually fits at the project's medium breakpoint. Match the specified line height and load the real font. Use aspect ratios and object position to preserve crops.

For a shipment detail, keep the name flexible, amount aligned and action available. This example assumes the project's base colours and spacing.

```html
<div class="flex items-center gap-4 border-b border-slate-200 py-3">
  <div class="min-w-0 flex-1">
    <h3 class="break-words text-base font-semibold">Coastal warehouse</h3>
    <p class="text-sm text-slate-600">Shipment 412</p>
  </div>
  <span class="shrink-0 tabular-nums">128 units</span>
  <a href="/shipments/412" class="shrink-0 underline focus-visible:outline-2">Open</a>
</div>
```

## Verify the result

Keep complete class names discoverable by the project's build. Map variants explicitly and preserve keyboard, hover, disabled and reduced-motion states. Run the relevant build and inspect the rendered route. Compare computed dimensions and line breaks with the source board. Check narrow widths and theme changes. If a rule is missing inspect class discovery, inherited styles and conflicting utilities before adding overrides.

For a requested static export, `Export([home],"html-tailwind","./preview.html")` gives a starting file. Open it and check the available assets and interactions in the intended environment.
