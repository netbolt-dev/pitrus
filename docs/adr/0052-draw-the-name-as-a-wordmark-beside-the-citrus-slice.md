# 0052. Draw the name as a wordmark beside the citrus slice

- Status: accepted
- Date: 2026-12-21

## Context

The logo, a citrus slice, was chosen on 2026-12-18 (`docs/logo/pitrus.svg`, section 9.1 of the architecture). The
name beside it was left open: the interface, the site and the README write "Pitrus" in Geist, the typeface of the
interface, next to the slice.

On 2026-12-21 the maintainer brought an image of the name in a lettering they chose, 340 by 118 pixels, shown on
paper: thin strokes of one width with rounded corners, four letters cut open, and a gradient from amber on the P
to rust on the s. The image was measured column by column: a cap height of 77.5 pixels, a stroke of 7.25, an x-height
of 57, corners of one radius, cuts of 5 to 7 pixels. The name was then redrawn as geometry and laid over the image;
the two cover each other letter by letter at 0.74 to 0.89 (intersection over union), the rest being the anti-aliased
edges and the relief of the paper. Its colours, the grey of the paper taken out, run from about `#E6A94A` on the P
through `#D67D3F` on the r to `#C7633A` on the s.

The redrawn name, the lockups with the slice and their rules were laid out on a brand page in the maintainer's Figma
file, outside the repository, and the maintainer accepted them the same day.

## Decision

- **The wordmark is drawn, not set in a typeface**: `docs/logo/pitrus-wordmark.svg`, outlines with true arcs, 391.613
  by 100 for a cap height of 100. One stroke width, 9.355, about a tenth of the cap height; an x-height of 73.548;
  quarter-circle corners of one radius in the P, the t, the r and the u (24.516 on the centre line), tighter in the s
  (12.903 and 15.226); stroke ends cut square; the dot of the i a circle of 15.484, wider than the stroke.
- **Four cuts**, as the rind of the slice opens for its large segment: the bowl of the P has no left side, the stem of
  the t breaks under its bar, the bottom of the u opens in its middle, the spine of the s opens on the left. The cuts
  of the t and the u are 7.742 wide, the one of the s 7.581.
- **A gradient from left to right** across the word: amber `#EEA43C`, the orange of the slice `#E8731F` in the middle,
  rust `#CC5424`. The image's ends are kept, its middle moved onto the slice's orange so that the word and the symbol
  share a colour. The same gradient serves on a light and a dark background.
- **One colour when the gradient cannot be reproduced** (printing in one colour, engraving, embroidery): the word in
  orange `#E8731F` or ink `#1A1714` on a light background, in white on a dark one. The slice keeps its two tones in
  every case, since its one-colour versions were set aside on 2026-12-18.
- **Three arrangements.** The horizontal logo, `docs/logo/pitrus-horizontal.svg`, comes first: the slice at 1.28
  times the cap height, centred on the capitals, 0.32 times the cap height away (551.613 by 128). The stacked logo,
  `docs/logo/pitrus-stacked.svg`, for square or narrow formats: the slice at 1.76 times the cap height, centred above
  the word, 0.4 times the cap height away (391.613 by 316). The slice alone, `docs/logo/pitrus.svg`, where the name is
  already written beside it: favicon, catalog template, avatar.
- **Clear space and sizes**: around a logo, a margin of half the slice, free of text and edges. The horizontal logo no
  narrower than 120 pixels on screen, 30 millimetres in print; the slice alone down to 16 pixels.
- **The files of `docs/logo` are the reference.** The wordmark is placed as a file, never retyped in Geist or another
  typeface. A change of its drawing goes into these files first, then into the brand page of the Figma file, which
  holds the same shapes as components and the colours as styles.

## Consequences

- The name gets a shape of its own, tied to the slice by its cuts and its colours, where Geist gave it the look of any
  text of the interface.
- The interface (its menu and the top of its single column), the header of the site and the README still write the
  name in Geist beside the slice. Moving each to the horizontal logo is a change of its own, with its checks: the
  screenshots of the site taken again, the alternative text of the image kept to the name.
- The amber start of the gradient contrasts little with a light background, about 2 to 1 on the light theme's
  `#FAF9F7`. The contrast rules of WCAG exempt logotypes, and the P stays recognisable by its shape; where it reads
  poorly, the one-colour orange word is the fallback.
- Below 120 pixels, the stroke falls under 2 pixels and the cuts fill in: the slice alone takes over.
- The square application icon stays a proposal on the brand page, as section 9.1 left it: to take up again if an
  application icon is asked for.

## Alternatives considered

- **The name set in Geist**, as the interface writes it: no character of its own, and the same text as every label of
  the screens.
- **The image as it is**, as a bitmap or an automatic trace: it carries the relief of the paper and its irregularities
  (cuts of 5 to 7 pixels, a stroke that varies by half a pixel). The geometry keeps one stroke, one radius and one cut
  width.
- **The word in the slice's orange only**, without a gradient: flatter, and further from the lettering the maintainer
  chose. It remains the one-colour version.
- **Another size of slice in the horizontal logo** (1.1 to 1.5 times the cap height were compared): the larger ones
  outweigh the thin strokes of the word, the smaller ones read as a bullet before it.
