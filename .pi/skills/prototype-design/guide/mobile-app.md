# Compose a mobile screen or flow

## Select the moments

Respect a one-screen request. For a flow, choose the few states that reveal the actual journey. A route planner might show discovery, the chosen walk, a changed start time and the saved itinerary. Place comparable device boards in journey order on the same page. Name them after the user's state. Keep widths and platform conventions consistent.

A phone held at arm's length rewards a clear subject and compact, readable text. Vary the dominant region as the task changes. Discovery might use a photograph, route selection a map and confirmation a list of times. Keep the selection and the next action recognisable.

## Structure the screen

Start at the target size, for example 390 × 844. Use a vertical board with a top safe region, a flexible body and any persistent bottom controls. Check the reference device for insets and status symbols. A 60px top region, 16–20px body insets and 44px targets make a useful first pass. Keep icons smaller than their touch surfaces.

For three to five stable destinations, try equal-width items, 22px icons and short labels. Fit the active icon, label and a visible state change in the same target. Allow bottom clearance for the home gesture. Use a back action in a focused detail flow. Avoid covering the last list row or a form action. For an explicitly long feed, let the canvas show the full content and also check the first viewport.

## Example and verification

For a 6 km walk, keep the selected route, distance, start location and revised time identical between the map, selection and saved result. Use `focusBoard` for navigation. Use `toggle` with `alternate` for local switches. See `design_help({topic:"button,views,play"})`.

Inspect actual-size screenshots of the start and result. Check the longest translated destination, touch spacing, smallest text and keyboard-sensitive fields. Operate the primary path with `Play`, verify the visible success state and test returning to the same selection. Recheck the inactive icons and the final row at the narrowest requested size.
