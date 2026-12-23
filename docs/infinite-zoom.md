# A zoom without a bottom

How FractalFlow shows the Mandelbrot set magnified a googolplex times, 10^(10^100),
in a fraction of a second; why the picture is the right one; and what that rests on.

<p align="center">
  <img src="googolplex.png" width="640"
       alt="Spiral arms of the Mandelbrot set, magnified a googolplex times">
</p>

This continues [Zooming for free](depth-free-zoom.md), where the first thousands of
iterations of a view are summed up in one polynomial and the GPU cost stops depending
on the depth. What still grew with the depth was the camera: at 1e-1000 its position
takes a thousand digits, and at a googolplex it would take a googol of them.

## Moving the camera instead of the digits

Let $f(z) = z^2 + c$, and take a view of a Julia set, of radius $R$ around $z$. Write
$Z_j = f^j(z)$, $A_j = (f^j)'(z)$, and $g_j(\delta) = f^j(z+\delta) - Z_j$. Then
$g_{j+1} = 2Z_jg_j + g_j^2 = 2Z_jg_j\left(1 + \frac{g_j}{2Z_j}\right)$, and therefore,
exactly,

$$f^k(z + \delta) = Z_k + A_k\,\delta\,\prod_{j<k}\left(1 + \frac{g_j(\delta)}{2Z_j}\right).$$

While the images $g_j$ of the view are small, the product is 1 for all purposes: $f^k$
moves the whole view by a similarity, a scale $|A_k|$ and a rotation $\arg A_k$. And a
point escapes exactly $k$ iterations after its image does. So:

> The view of radius $R$ around $z$, and the view of radius $|A_k|R$ around $f^k(z)$
> turned by $\arg A_k$, are the same picture.

That is the classical self-similarity of Julia sets. Here it moves the camera. When its
coordinates have grown long, the camera is *pushed* forward by $f^k$: the coordinates
become short again, and what they have shed is kept as three numbers, the decades
gained, the angle, and the iteration count. Then the zoom goes on, wherever the user
steers it, and is pushed again some way further. Each push is remembered, so zooming
out retraces the way.

*How close to 1 is the product?* Each push stops while the image is under $2^{-200}$ and
checks at every step that $|g_j/2Z_j| < 2^{-73}$. With at most 400,000 steps the whole
product differs from 1 by less than $2^{-54}$; in practice the images grow geometrically
and only the last few count. The shaders round at $2^{-24}$.

Nothing here depends on how deep the camera already is. The error does not build up from
push to push either: the images of a deeper view are smaller at every earlier step.

## Any depth at once

Dropping to 10^-1,000,000 one push after the other takes a while. But next to the fixed
point $\alpha = (1-\sqrt{1-4c})/2$ the map does the same thing over and over: a turn and
a stretch by $\lambda = 2\alpha$. $K$ turns multiply the view by $\lambda^K$, for any
$K$, and

$$\log_{10}|\lambda^K| = K\,\frac{\ln|\lambda|}{\ln 10}, \qquad
  \arg\lambda^K = K\arg\lambda \bmod 2\pi .$$

With $K$ a number of a hundred digits this is two multiplications, provided $\ln\lambda$
and $\pi$ are known to a hundred and thirty: the complex logarithm is computed in
arbitrary precision ([`bigLog.ts`](../src/core/bigLog.ts)), and the product reduced
exactly before anything is rounded.

So the way down to 10^-N is: from the current view into a preimage of $\alpha$; $K$
turns, $K$ chosen so that the depth comes out at $N$; then out again through random
scenery, so that no two places at the bottom look alike. The place exists and is a
definite one. Its coordinates have $N$ digits, which nobody will ever write.

The field in the panel accepts depths of up to a thousand digits, 10^-(10^1000).

## The Mandelbrot set

The Mandelbrot set is not the Julia set of anything, and it is not self-similar: it is
full of small copies of itself. But around a *Misiurewicz point* $c^*$, a branch point
where the critical orbit falls on a repelling cycle, it is asymptotically similar to a
Julia set, that of $c^*$ around $c^*$ (Tan Lei, 1990). In the terms above: let $\kappa_n
= \sum_{j\le n} 1/A_j$, with $A_j = (f_{c^*}^j)'(c^*)$, and $\kappa = \lim \kappa_n$.
The pixel $c^* + \delta$ of the Mandelbrot set and the pixel $c^* + \kappa\delta$ of
the Julia set have, to first order, the same orbit.

So the camera zooms into the Mandelbrot set as such, then **crosses over** to the Julia
set of $c^*$, turned by $\arg\kappa$, and from there goes on without a bottom.

Nothing in this asks $c^*$ to be a Misiurewicz point: that only makes it a point known to
any number of digits from its equation, on the way to a depth that no digits can hold. By
hand the zoom goes anywhere, drawn as the Mandelbrot set itself, small copies included
([the third note](anywhere.md)). It crosses over at 1e-1050, when its coordinates have
grown long, at the point it is heading for.

When may it cross? To second order the two pixels part by a fraction $|\delta|\,Q$ of
the view, with

$$Q \le \sum_j \frac{|A_j|\;|\kappa_j^2 - \kappa^2|}{2\,|Z_j|\;|\kappa|},$$

which is computed for each $c^*$. The camera only crosses once $|\delta|\,Q < 2^{-26}$. This estimate is itself tested: drawn at $|\delta|\,Q = 1$ the two
sets disagree on 92% of the pixels, at 1/16 on 19%, at 1/1000 on 3%, which is the usual
share of chaotic ones. $Q$ is large next to a small copy of the set, which has no
counterpart in the Julia set: there the camera does not cross. It enters the copy instead,
and goes on in the whole set that it finds there ([the fourth note](levels.md)).

One consequence worth stating. Past the crossing there are no small copies any more. In the
Mandelbrot set they are there at every depth, but in a view of height $s$ they are, as a
rule, about $s$ times smaller than the view.

## Evidence

**Against exact iteration.** Every pixel of 46 views, iterated directly in exact
integers by a script that knows nothing of all this
([`deep_reference.py`](../scripts/deep_reference.py)), compared with what the GPU draws.
The starred views are drawn by a pushed camera.

| View | Height | Interior flips | Over 1 iteration off | Median error |
|---|---|---|---|---|
| Julia, typical point | 1e-1000 | 0 | 4.08% | 0 |
| the same, pushed* | 1e-1000 | 0 | 4.03% | 0 |
| Julia, typical point, pushed* | **1e-10000** | 0 | 3.12% | 0 |
| Mandelbrot, as itself | 1e-10 | 0 | 0.51% | 3e-5 |
| Mandelbrot, as itself | 1e-1000 | 0 | 0 | 0 |
| Mandelbrot, drawn as a Julia set | 1e-100 | 0 | 0.05% | 0 |
| the same, pushed* | 1e-100 | 0 | 0.05% | 0 |
| Mandelbrot, drawn as a Julia set | **1e-1000** | 0 | 0 | 0 |
| the same, pushed* | 1e-1000 | 0 | 0 | 0 |

For the Mandelbrot rows the reference iterates each pixel from 0 with its own $c$, a
thousand digits long. A push changes nothing measurable: the few percent are the pixels
no float32 renderer can settle, and are as many with it as without
([their certificate](depth-free-zoom.md#is-the-picture-right)).

**The closed formula.** For three sets, the starting point that $K$ turns lead to is also
computed the long way, digit by digit, with thousands of exact square roots, and the
picture there, at 1e-120, 1e-300 and 1e-400, is the one the formula gives
([`descent.test.ts`](../tests/descent.test.ts)). $\pi$ and $\ln 10$ are checked to a
hundred digits, and one more turn after 10^30 of them adds exactly $\lambda$.

**Beyond.** Nobody can iterate a pixel at a googolplex: it would take 10^101 iterations
on numbers of 10^100 digits. There the picture rests on the two statements above, on the
same code having been checked everywhere a check is possible, and on the formula being
the same for $K = 10^3$ and $K = 10^{101}$.

**Cost.** On an Apple M5 Pro in Chrome a click on *1000* or *googol*, in the Mandelbrot set,
shows the picture after 0.14 and 0.15 s. A dive runs at the pace of the screen, from a
googolplex as from the surface.

## What is known, and what we did not find

The mathematics is not new: self-similarity of Julia sets at repelling points,
linearisation, and for the Mandelbrot set Tan Lei, *Similarity between the Mandelbrot
set and Julia sets*, Comm. Math. Phys. 134 (1990). Endless zoom loops at such points are
a classic of the genre, and rest on the picture repeating.

We have not found a renderer that uses it as a camera: free to move, through scenery
that does not repeat, at a depth that is known, with an error bound, and for depths past
what digits can hold. The search for this one was short, a few web queries, and the main
forum of the field could not be read at the time: take it as "not that we know of".

This is also not a race won against deep-zoom renderers such as FractalShark or
Fraktaler-3, which reach tens and hundreds of thousands of decades at *arbitrary* points of
the Mandelbrot set, small copies included. That is a harder problem. [The third
note](anywhere.md) takes it on, down to about 1e-9000, and compares; [the
fourth](levels.md) goes further, without their digits.

## Limits

- No small copies of the Mandelbrot set past the crossing, as said above.
- A view centred exactly on a point that falls on 0 cannot be pushed: $f$ folds it in
  two there. The zoom stops at 1e-1080 on such a point.
- Away from the edge of the set there is nothing to see at any depth. The zoom stops
  there too, and says so.
- A link holds the picture, not the way back up: opened below 1e-1050, it can be zoomed
  out only to where it was last pushed.
- The depth and the angle are sums of rounded numbers. After a million pushes the
  picture may be turned by about 1e-10 radian from the true one.
