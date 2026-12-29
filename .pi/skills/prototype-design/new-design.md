# Find a direction

## Understand the object

Determine the audience, medium and practical question. A poster seen from a platform has seconds to convey a date and place. A purchasing screen has to show the difference between available options at a useful scale. A print fold changes the order someone sees information. Use the requested dimensions and number of views.

Look at supplied assets before deciding on sections. For a real product study the actual wording, mark, pictures, typography and evidence of how it is used. Record the facts that cannot change, the design choices open to interpretation and any missing material that must be identified as sample content.

## Try different openings

Write down the most concrete thing the audience could recognise without the headline. Try making that thing the whole opening. Then try a different relation, such as a comparison at two scales, a deliberate change of viewpoint, or the moment something changes state. Use `design_style({topics:["composition"]})` to survey directions. Load one using `name`. Its `identity` and `creativeRange` suggest possible uses. Its `options.fontRoles` and `options.fonts` tell you which role names and face names to use in `params`.

For example, `design_style({name:"Aerial Gravitas",params:{colorPalette:"Forest Sage",headings:"Space Grotesk",decorativeImagery:"Cartographic Grid Overlay"}})` keeps the direction while choosing a map treatment. Check `ignoredParams` and the available choices. Explicit `params.colorPalette` takes priority over the optional `palette` argument. Use the returned `typography` entries directly on text, and `shadowLayers` as an `effect` array where available. Omit treatments that compete with the subject. A change to a typeface needs a fresh width and wrapping check.

For a railway exhibition, an overhead track drawing can become a timetable. A close view of a punched ticket can become the entry pass. Either gives the reader something recognisable to follow. Choose the stronger route and work out one later application before drawing every section.

## Develop and test

Set the most difficult element early. Request pictures when the frame exists, then keep editing the adjacent material. Try the real headline next to the subject at the final size. Keep labels and controls editable. Include the secondary information a person needs here, along with the actual action, state or result.

Review the whole at a distance and compare two passages at detail size. If the same badge and background are doing all the work of connecting them, carry a real object, scale, pattern of use or question into the later content. Recheck the actual output after repair. See [execution](execute.md) for calls.
