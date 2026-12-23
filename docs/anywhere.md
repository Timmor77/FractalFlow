# The Mandelbrot set, anywhere

How FractalFlow draws the Mandelbrot set at any point and any depth that digits can
hold, its small copies included, in a few milliseconds per frame.

This is the third note. [Zooming for free](depth-free-zoom.md) sums up the first
iterations of a view in one polynomial. [A zoom without a bottom](infinite-zoom.md) moves
the camera along its orbit. Both leave out what makes the Mandelbrot set the Mandelbrot
set: the small copies of itself that it is full of. This note is about them.

<p align="center">
  <img src="gallery/mandelbrot-copy-1e-146.png" width="640"
       alt="A small copy of the Mandelbrot set, 1e-146 high, in rings of colour">
</p>

*A copy of period 6,596, in a view 1.9e-146 high: 4.5 ms of GPU time at 1080p, on a laptop.*

## What goes wrong next to a small copy

A pixel iterates $z \to z^2 + c$ from $z = c$, with its own $c = c_0 + \delta$. Deep down
all the pixels follow the orbit $Z_n$ of the centre as one small blob, and the first
polynomial takes them through that at once.

Next to a copy of period $p$, that blob comes back to 0 after $p$ iterations. In a view
$10^{-1000}$ high, $z_p$ is about $10^{-500}$. A float32 can hold such a number, given
an exponent of its own. But the next iterate is $c + z_p^2$, and the square is gone: what
told two pixels apart is lost. And the same happens every $p$ iterations from then on,
for as long as the pixel stays around, with $p$ in the thousands or the millions.

The usual answer is to go on by perturbation, one offset per pixel along the reference
orbit, skipping what can be skipped with a tree of linear maps (bilinear approximation).

## The ladder

But a pixel that comes back to $w$, close to 0, does something simple next. It starts again
from $c_0 + w^2 + \delta$: *next to* $c_0$, whose orbit is known. So everything that can
happen to it depends on two numbers, $w^2$ and $\delta$. And on the scale of $w^2$ more
than anything: the smaller, the longer it will follow the orbit of $c_0$.

So, once for all pixels and all passages, take the scales $r = 2^{-8}, 2^{-12}, 2^{-16},
\dots$ down to the size of the view, and for each compute the polynomial

$$F_r(x, q) = f^k\big(c_0 + r\,x + (1-\kappa)\,\delta\big), \qquad
  x = \frac{w^2 + \kappa\delta}{r}, \quad \delta = Rq, \quad |x|, |q| \le 1,$$

with $k$ as large as degree 15 in $x$ can describe. These are the rungs of the ladder. A
pixel at $w$ picks the rung of its scale, evaluates it, and is $k+1$ iterations further:
at ordinary scale, where plain float32 iteration takes over, or close to 0 again, on
another rung. **One polynomial per passage, whether it takes ten iterations or ten
million.** Nothing is searched, and there is no tree.

**Where κ comes from.** To first order the pixel at $w$ with the parameter $c_0 + \delta$
behaves like the one at $w^2 + \kappa\delta$ with $c_0$ itself, where $\kappa = \sum 1/A_j$
and $A_j = (f^j)'(c_0)$. That is the similarity between the Mandelbrot set and Julia sets
(Tan Lei, 1990), which the [second note](infinite-zoom.md#the-mandelbrot-set) uses to move
the camera. Here it is a change of variable: with it, what is left of $q$ is tiny, and
three more small polynomials, for $q$, $q^2$ and $q^3$, of degree 7, 3 and 1, are enough.

**How good are they?** As in the first note, each rung is a Taylor model: the truncation
comes with a bound, on the whole of both discs. It is followed step by step together with
the rounding that float32 will add, and the rung ends where the sum of the two is least.
In the tests every rung of a ladder is compared with exact integers.

**Going fast on the CPU.** The orbit of $c_0$ is never needed much past $p$: when the
whole blob is close to 0 it starts again from the beginning (*rebasing*, Zhuoran, 2021).
And the stretches where the map is linear, nearly all of it, are crossed by bisection
through stored derivatives, or in one leap from one passage near 0 to the next. The rest is
shared: as long as they follow the orbit of $c_0$ all rungs are one and the same power
series in $s$, cut at different places. So one walk along the orbit makes them all, each
going on from where the one above stopped, with a disc 16 times smaller; by Schwarz's lemma
what was cut off shrinks 256 times. The 2,489 rungs of a view at 1e-3000 take 40 ms that way
and took 270 one by one. Planning a
frame at 1e-117, which skips 14,312 iterations, takes 0.7 ms. When the zoom goes on, two or
three rungs are new and the others are kept.

## Inside a copy

Around a copy of period $p$ the rung that leads from 0 back to 0 is linear in $w^2$:
$w \to A w^2 + Z_p + D\delta$. With $u = Aw$ this reads

$$u \to u^2 + C, \qquad C = A Z_p + AD\,\delta,$$

the Mandelbrot set itself, $|AD|$ times smaller and turned by $-\arg AD$ (this is Douady and
Hubbard's renormalisation, 1985). So the shader iterates that, $p$ iterations at a time,
at the speed of the original, and tests its cardioid and its disc in closed form: the
black inside of a copy costs nothing.

The same two numbers find the copies. The first time the image of a disc of parameters
covers 0, the disc holds the centre of a copy of that period. Newton's method gives its
digits, doubling them at each step, and $AD$ gives its size. *Nearest mini-Mandelbrot* does
that and flies there. The dive goes from copy to copy: on the way to one, the patterns
around it are twice as intricate each time what is left of the depth is halved; before it
is reached, another one, much smaller, is chosen in its surroundings.

## Evidence

**Against exact iteration.** For each view, every pixel iterated from 0 with its own $c$, in
integers of the full length, by [a script](../scripts/deep_reference.py) that knows nothing
of the above; the centres of the copies are recomputed there too, by Newton's method in
arbitrary precision.

| View | Height | Iterations skipped | Interior flips | Misplaced | Bias |
|---|---|---|---|---|---|
| Copy of period 197 | 1e-29 | 591 | 0 | 0.17% | 0 |
| Copy of period 2,314 | 1e-55 | 6,942 | 0 | 2.08% | 0 |
| Copy of period 2,627 | 1e-115 | 7,881 | 0 | 0.09% | 0 |
| Copy of period 31,251 | **1e-351** | 125,004 | 0 | 0 | 0 |
| Around a copy of period 972 | 1e-50 | 1,925 | 0 | 1.81% | 0 |
| In the valley of a copy | 1e-33 | 15,606 | 0 | 2.66% | 0 |
| A copy in a copy, period 953 × 16 | 1e-56 | 20,966 | 0.04% | 2.73% | 0 |
| Around a branch point | 1e-1000 | 8,230 | 0 | 0.10% | 0 |

*Interior flips*: pixels on the wrong side of the boundary. *Misplaced*: pixels whose value
is nowhere to be found in the reference within a pixel of there; the Julia views of the
first note have up to 3.5% of them, and [their certificate](depth-free-zoom.md#is-the-picture-right)
says why no float32 renderer does better. *Bias*: median of the signed errors. WebGL2 and
WebGPU agree on all of them.

**Two ways to the same picture.** At 1e-1050 the camera leaves the Mandelbrot set for the
Julia set that it resembles there. The view is drawn both ways, by two methods that
share little, and compared pixel by pixel ([`mandelbrot.test.ts`](../tests/mandelbrot.test.ts)).

**Mistakes on the way.** A picture can be flat and fast. Two scenes of the list below came
out in one colour at first, in 60 ms: the image of the view was given up as not growing
after three turns around a copy, when it needed a hundred. Since then every scene of the
list has been looked at, and all but the deepest checked against exact iteration on a
sample of their pixels, from 3 to 400 depending on the cost, with no interior flip.

## Time

The scenes are not ours: they are the *ladder* of the public
[benchmark kit](https://github.com/WindySnowOwl/fractadyne/tree/main/bench-kit) of Fractadyne,
for which its author has
[published](https://github.com/AloneButUnsober/FracturingFog/issues/1638) the time that
each program reports for its own render. 3840×2160, one sample per pixel, everything from
nothing: digits, orbit, ladder, frame.

| Scene | Magnification | FractalFlow | FractalShark 0.545 | Fractadyne 0.3 β22 | Fractal Zoomer 1.0.9 |
|---|---|---|---|---|---|
| Copy, period 128 | 1.3e13 | **0.029 s** | 0.17 | 0.7 | 1.25 |
| Copy, period 448 | 5.2e33 | **0.013 s** | 0.10 | 0.6 | 1.29 |
| Copy, period 2,066 | 3.4e96 | **0.021 s** | 0.11 | 0.6 | 1.35 |
| Copy, period 4,796 | 2.3e296 | **0.027 s** | 0.11 | 0.6 | 1.44 |
| Copy, period 14,416 | 3.4e1000 | **0.068 s** | 0.14 | 0.7 | 3.44 |
| Copy, period 41,722 | 1.0e3000 | 0.56 s | **0.49** | 0.7 | 4.22 |
| Copy, period 137,396 | 3.4e10002 | 11.5 s | 6.49 | **3.4** | 10.2 |
| Spiral | 1.0e13 | **0.005 s** | 0.09 | 0.4 | 0.86 |
| Spiral | 1.0e33 | **0.007 s** | 0.12 | 0.5 | 0.95 |
| Spiral | 1.0e100 | **0.005 s** | 0.09 | 0.4 | 0.88 |
| Spiral | 1.0e300 | **0.009 s** | 0.10 | 0.4 | 1.01 |
| Spiral | 1.0e320 | **0.010 s** | 0.10 | 0.4 | 1.60 |
| Spiral | 1.0e1000 | **0.045 s** | 0.16 | 0.4 | 2.11 |
| Spiral | 1.0e3000 | **0.61 s** | 0.82 | 0.7 | 3.02 |
| Copy in a copy, period 953 | 1.3e53 | **0.013 s** | 0.11 | 0.6 | 1.33 |
| … period 15,248 | 2.1e57 | **0.044 s** | 0.14 | 0.8 | 1.48 |
| … period 121,984 | 1.7e66 | **0.079 s** | 0.29 | 1.4 | 3.58 |
| … period 951,094 | 2.1e68 | **0.41 s** | 1.34 | 7.6 | 13.8 |

**This is not a race on equal terms.** FractalFlow ran on a 2026 laptop (Apple M5 Pro),
through Dawn, Chrome's WebGPU, under Node; the others on a Ryzen 9 3950X with an RTX 3080,
in another room, at another time. The M5 has the faster core, which counts for the orbit;
the RTX 3080 has the faster GPU. And each program stops its own clock where it sees fit:
ours leaves out compiling the shader and writing the file. What can be read from the table
is the order of magnitude, and where it turns: **past 1e1000 the time goes into the
arithmetic of the orbit**, on JavaScript's `BigInt`, one thread, and the native programs,
with MPFR or on the GPU, are ahead and pull away. Three scenes of the ladder, at 1e10000 and
1e30000, were not run.

To run them again: `npm run gpu:scenes -- <directory of .kfr files>`.

**In motion.** In Chrome on the same laptop, in a 1920×1080 window: twenty seconds of dive from
1e-100, twenty more from 1e-280, and a flight to a copy across 80 orders of magnitude in
twelve seconds all ran at 60 frames per second, the cap of the test browser, without one
frame longer than 17 ms.

## What is known, and what we did not find

Perturbation with rebasing, bilinear approximation, their use in stages for each level of
copies (Zhuoran's *linear approximation*, in Imagina and FractalShark), iterating
$u^2 + C$ inside a copy (in the same two, under the name AT), the search for the
period of a disc and Newton's method for its centre are all known, and older than this
program. NanoMB2, by knighty, in Kalles Fraktaler, has one bivariate polynomial for each
copy of a chain.

We did not find one polynomial per scale of $|w|^2$ in the place of the tree, nor $\kappa$
as the variable that makes it possible. The main forum of the field refuses automated
reading, and was not searched: take it as "not that we know of".

## Limits

- From the digits of a place, other programs are faster past 1e1000. The zoom itself goes on
  without a bottom: into a small copy, [and the copies in it](levels.md), or as the Julia set
  that the Mandelbrot set resembles where there is none. That one has no small copies. Next
  to a copy, and without ever entering it, it stops at 1e-9000.
- In float32, the iterations themselves round. In a copy of a copy, where the counts are in
  the tens of thousands and change by dozens from one pixel to the next, 39% of them are more
  than one iteration off, by 4 millionths of the count in the median.
- A pixel is taken for an interior one after 4,000 steps, a rung counting for eight. Next to
  the boundary of a copy a few that would still escape are black.
- From the whole set, a place at 1e-100 is found in 30 to 40 ms, and one at 1e-300 in 0.3 to
  3.4 s. At 1e-1000 the search for the next copy can take the better part of a minute. It
  runs in a worker, and a dive waits for it.
