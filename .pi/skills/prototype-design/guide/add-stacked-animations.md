# Animate a sequence as content comes into view

## Give the sequence a purpose

Identify which items belong to one thought and which should stay still. Let the reading order set the timing. A title can introduce a short argument, followed by a picture and a call to action. A comparison that people need to see together should arrive together. Keep controls functional immediately and leave room for images before loading.

## Establish a rhythm

Use the project's motion primitives first. A short rise of 8–16px ending in place, a 300–450ms duration and a 50–90ms stagger can work for a small group. End the whole sequence quickly. Cap the delay for long groups and trigger separate groups independently. Animate opacity and transform to keep the surrounding layout stable.

One option is to keep the final state visible by default and apply a one-time animation class when a group first intersects the viewport. The page remains readable when JavaScript is unavailable. Give siblings a local zero-based `--order` value.

```css
@media (prefers-reduced-motion: no-preference) {
  .arrived > [data-step] {
    animation: enter 360ms ease-out both;
    animation-delay: calc(min(var(--order, 0), 4) * 65ms);
  }
  @keyframes enter {
    from {
      opacity: 0;
      transform: translateY(12px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
}
```

Use a shared `IntersectionObserver` to add `arrived` once per group and stop observing it. Disconnect on unmount. Trigger tall groups on a visible edge or divide them into smaller sections. Skip animation when restoring an already-visible region or when a focused control needs immediate attention.

## Test the timing

Open the real route in the built-in browser. Check a fresh load, direct entry into a later section, a quick scroll and a return visit. Test narrow screens, keyboard focus, disabled scripting and reduced motion. Verify that the final arrangement matches the static design, that content stays available during delays and that revisiting a section does not replay every entrance.
