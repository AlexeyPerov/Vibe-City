# Proto-3 icons

Six palette icons of the proto-3 catalog (P3-13), one per power plant and water building:
`windTurbine`, `gasPlant`, `coalPlant`, `oilPlant`, `waterTower` and `waterPump` in
`src/ui/components/icons.ts`. The other kinds of a family show their family's proto-2 icon
(`police`, `fire`, `school`, `hospital`, `park`, `plaza`, `recycling`, `incinerator`).

They are hand-drawn flat SVG on the proto-2 set's grid and palette: a 24×24 viewBox, the artwork in a
20-unit optical box, transparent background, the proto-2 colours (cream `rgb(225,228,215)`, teal
`rgb(98,183,172)`, blues `rgb(34,103,141)` / `rgb(68,121,231)` / `rgb(113,184,223)`, amber
`rgb(229,189,107)`, terracotta `rgb(207,130,95)`, green `rgb(118,168,119)`, slate `rgb(137,158,170)`).
Their own fills do not inherit `currentColor`; `Icon` dims them inside disabled buttons like the
proto-2 set.
