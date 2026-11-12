# Proto-2 icons

The approved **Recraft v4** set is the default for the 13 proto-2 icon names in
`src/ui/components/icons.ts`: `police`, `fire`, `school`, `hospital`, `park`,
`plaza`, `waste`, `landfill`, `recycling`, `incinerator`, `densityLow`,
`densityMedium`, and `densityHigh`.

Use the existing component API, for example `<Icon name="plaza" size={24} />`.
The SVGs have transparent backgrounds and a 24×24 viewBox, with the artwork
centered in a 20-unit optical box. Their own fills preserve the approved palette;
they do not inherit `currentColor`. `Icon` dims and desaturates them inside disabled
buttons. Existing HUD icons continue to use their inline `currentColor` paths.

Vite imports these files as asset URLs, so development and production builds do
not depend on the ignored local `specs/` directory. Keep the files in this folder
as the runtime source of truth.

Generated with [Recraft V4 Styles Vector on fal.ai](https://fal.ai/models/recraft/v4/style/text-to-vector),
using one shared style and precise matching. The set was selected by the project
owner on 2026-11-12. These files retain the selected geometry and normalization.
The working [contact sheet](../../../../../specs/proto-2/art/ui-icons.png) and
[art guide](../../../../../specs/proto-2/art/README.md) are versioned with the
proto-2 handoff. Discarded variants and temporary generation records were removed.
