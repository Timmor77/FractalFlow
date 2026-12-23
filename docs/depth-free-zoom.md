# Zooming for free

How FractalFlow draws a Julia set at a view height of 1e-1000 with the GPU cost of
a shallow view, how far each pixel is from an exact one, and what in this is new.

Everything measured below comes from the scripts named next to it, on an Apple M5
Pro. The raw numbers are in [`validation/results`](../validation/results).

## The idea

A pixel at offset $\delta$ from the reference point $Z_0$ satisfies, after $n$
iterations of $z^2+c$, $z_n = Z_n + \delta_n$ with

$$\delta_{n+1} = 2Z_n\delta_n + \delta_n^2 .$$

Perturbation renderers run that recurrence for every pixel. Two facts make a Julia
set special.

**There is no $\delta c$ term.** $c$ is the same for the whole picture, so
$\delta_n$ is a polynomial in $\delta_0$ alone, with no constant term. Write
$\delta_0 = Rq$, where $R$ is the radius of the view and $|q|\le 1$. Then
$\delta_n = g_n(q)$, one function for the whole frame:

$$g_{n+1} = 2Z_n g_n + g_n^2, \qquad g_0 = Rq .$$

**A small disc of the Julia set grows into a large one.** Around a point of the Julia
set $g_n$ expands until the picture has ordinary size, 0.1 to 1, and until then it is
very nearly linear. A dozen coefficients describe it.

So the CPU follows the coefficients of $g_n$, once per frame. The shader evaluates
one polynomial of degree 16 per pixel, lands $n$ iterations further at ordinary
scale, and iterates $z^2+c$ from there in plain `f32`. The GPU receives no reference
orbit, no tiny number and no extended exponent. It cannot tell 1e-5 from 1e-1000.

## The certificate

The polynomial is cut at degree $D=16$, and the cut is bounded, not estimated. The
CPU carries a *Taylor model*: a polynomial $P$ and a number $t$ such that
$|g - P| \le t$ on the whole disc $|q|\le 1$. With $\|P\| = \sum |p_k| \ge \sup|P|$,
one step maps $(P, t)$ to

$$P' = 2ZP + \left(P^2\right)_{\le D}, \qquad
  t' = \left(2|Z| + 2\|P\| + t\right)t + \left\|\left(P^2\right)_{>D}\right\| .$$

*Proof.* Put $g = P + T$ with $|T|\le t$ and expand $2Zg + g^2$. What is not $P'$ is
$(P^2)_{>D} + 2ZT + 2PT + T^2$. $\square$

**In pixels.** Let $m = |p_1| - \sum_{k\ge2} k|p_k|$. If $m>0$ then $P$ is one-to-one
on the disc and $|P(a)-P(b)| \ge m|a-b|$. By Rouché's theorem there is a point $q^*$
within $t/m$ of $q$ with $g(q^*) = P(q)$ exactly. The truncation therefore *moves* a
pixel by at most $t/m$ and does nothing else to it. The jump goes on for as long as
that is under 0.001 pixel, and stops before any pixel of the view could have escaped.

When $m\le 0$ (the view holds a critical point of $f^n$, or its image is already
large) "moved by" has no uniform meaning. The same threshold is then applied to $t$
relative to the size of the image, and the plan says so (`oneToOne: false`).

This covers truncation in exact arithmetic. Rounding in the `float64` coefficients
adds about $n\cdot10^{-16}$ of the view, 1e-8 pixel at 36,000 iterations. Rounding in
the `f32` shader is larger, and is the subject of the next section.

## Is the picture right?

Compare the escape time of every pixel with a direct iteration in exact integers, and
the median error is below 2e-5 iteration, and 0 in most views. But 3 to 10% of the
pixels in the busiest views are more than one iteration off, shallow ones included. Next to the Julia set the escape
time changes completely within a thousandth of a pixel; no `f32` renderer can agree
there, and calling it chaos explains nothing about any given pixel.

The better question is whether each value is the exact value of *some* point nobody
could tell from the pixel. For $z^2+c$ that can be answered exactly. The inverse map
$\pm\sqrt{w-c}$ is explicit and contracts errors. Take the last iterate the GPU
computed for a pixel, pull it back with exact square roots, always choosing the root
on the side of the GPU's own orbit, down to iteration 0. The result $z^*$ is a point
whose true orbit ends where the GPU's did. Then iterate $z^*$ forward, directly, in
exact integers, and check that it escapes at the same iteration with the same smooth
count as the picture. That last check trusts neither the renderer nor the pull-back.

`npm run gpu:certify`, random pixels of 1920×1080 frames:

| View height | Pixels | Certified | Median distance | Largest distance |
|---|---|---|---|---|
| 3 to 1e-20, six views | 2,400 | 2,400 | 2e-5 to 4e-4 px | 0.0074 px |
| 1e-20 to 1e-100, five views | 1,893 | 1,893 | 6e-5 to 3e-4 px | 0.0047 px |
| 1e-300 and 1e-400, three views | 697 | 697 | 1e-4 to 3e-4 px | 0.0067 px |
| 1e-1000, two views | 109 | 109 | 2e-4 to 4e-4 px | 0.0037 px |

Every sampled value is the exact one for a point less than a hundredth of a pixel
away. In a 15360×8640 frame, where pixels are eight times closer together for the
same `f32`, the largest distance over 1,719 pixels is 0.053 pixel.

This is a sample, not a proof for every pixel of every view. It is also only about
position: which colour a pixel "should" have where the set is finer than the grid is
a sampling question, answered by averaging (below).

## What depth costs

![GPU time of a frame against the height of the view](depth_cost.png)

`npm run gpu:bench`, 1920×1080, one sample per pixel. *Version 1* is the previous
engine, a perturbation loop with rebasing, on the same GPU in the same run. It is
kept in [`src/bench/baseline`](../src/bench/baseline).

| | 1e-5 | 1e-20 | 1e-300 | 1e-1000 |
|---|---|---|---|---|
| GPU, around a fixed point | 1.1 ms | 0.8 ms | 1.1 ms | 0.9 ms |
| the same, version 1 | 10.4 ms | 21.8 ms | – | – |
| GPU, typical boundary point | 1.1 ms | 0.6 ms | 0.8 ms | 1.1 ms |
| the same, version 1 | 8.0 ms | 10.6 ms | – | – |
| CPU, opening the view | 0.5 ms | 0.4–1.0 ms | 2–5 ms | 22–60 ms |
| CPU, next frame of a zoom | 0.1 ms | 0.2–0.3 ms | 0.4–0.7 ms | 1–2 ms |

Not all of the gain comes from the jump. Even at 1e-1 the new loop is 5 to 6 times
faster, because plain `z² + c` needs no reference orbit and can run four iterations
per escape test. The jump accounts for the rest, and that part grows with the depth.

What still costs something at depth is the reference orbit, on the CPU, in arbitrary
precision. Its working precision follows the size of the image: after $k$ steps a view
has become a blob of radius $S_k$, and $\log_2(1/S_k)$ bits plus a margin are enough.
Near the critical point the blob is squared and the precision goes back up, at no
cost since products are exact before they are cut. One orbit serves the whole zoom
towards a point.

## The other pieces

**Interior.** When $c$ has an attracting cycle, a disc that $f^p$ maps into itself is
found and checked with the same kind of bound ($M\mapsto 2|z|M+M^2$). A pixel that
enters it is proved interior and stops, instead of running out its iterations.

**Colour.** At 1e-1000 a pixel escapes after 14,000 iterations, give or take a few hundred,
and a palette indexed by that count is flat. Colours are measured from a depth
counted in iterations, real-valued and continuous in the zoom, so a deep view has the
contrast of a shallow one and nothing jumps on the way down.

**Sampling.** The spare GPU time goes into 4, then 16 samples per pixel as soon as the
view is still, averaged in linear light.

**Somewhere to go.** A dive needs a point of the Julia set known to a thousand digits.
The inverse map again: pulling any rough point back along a random sequence of signs
gains digits at every step and stays on the set.

## What is new, and what is not

Known, and used here with thanks:

- perturbation and series approximation, K. I. Martin, 2013; rebasing, Zhuoran, as
  documented by [C. Heiland-Allen](https://mathr.co.uk/web/deep-zoom.html);
- Cauchy-type bounds on a truncated series, and pixel-independent remainder
  recursions, for the Mandelbrot set: *Notes on Mandelbrot set*,
  [2018 draft](http://persianney.com/fractal/fractalNotes.pdf);
- lowering the precision of the reference orbit as it advances, from the derivative at
  the centre: [gcollombet/mandelbrot](https://github.com/gcollombet/mandelbrot) and
  [Fractadyne](https://github.com/WindySnowOwl/fractadyne), 2026. Here the size of the
  image plays that part, which also handles critical points;
- shadowing of numerical orbits: S. Hammel, J. Yorke, C. Grebogi,
  [*Do numerical orbits of chaotic dynamical processes represent true
  orbits?*](https://doi.org/10.1016/0885-064X(87)90024-0), 1987;
- certified pictures of Julia sets by another route, cell mapping:
  L. H. de Figueiredo et al.,
  [*Images of Julia sets that you can trust*](https://webdoc.sub.gwdg.de/ebook/serien/e/IMPA_A/721.pdf), 2013.

That deep pieces of a Julia set are nearly conformal copies of shallow ones is
classical, and a dynamicist would call the consequence for rendering folklore. We are
not aware of a renderer that uses it this way for Julia sets (one certified polynomial
per frame, no reference data on the GPU, a cost independent of depth), nor of one
that certifies its pixels by exact pull-back. The search behind that sentence covered
the web, papers and source code, but the main forum of the field was unreachable at
the time.

## Limits

- **Not the whole Mandelbrot set.** There $c$ varies across the picture. The polynomial
  takes one more term and works, but next to the small copies of the set there is more to
  it: [The Mandelbrot set, anywhere](anywhere.md).
- **One GPU measured.** The shaders also pass the validation on SwiftShader, a
  software implementation with different rounding, but no other hardware was timed.
- **No tuned competitor.** The comparison is with this project's previous engine. The
  method of choice for the Mandelbrot set, bilinear approximation, was not measured
  against in an optimised form. It would skip the same iterations at some cost and
  leave the same ones to run.
- **The orbit costs more than the square of the number of digits**: 20 to 60 ms at
  1e-1000, far more at 1e-10000. The companion note removes that cost, and the digits.
- **CUDA** still runs the previous engine, down to 1e-20.
