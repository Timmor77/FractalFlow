# Copies inside copies

A small copy of the Mandelbrot set holds the whole set again, small copies included, and so
on for ever. FractalFlow uses that as a coordinate system. Once a copy fills the view the
camera **enters** it: it looks at the whole set again, with short coordinates, and what is
left behind is one line of an address. A mini-Mandelbrot in a view 10^-1,000,000 high, or
10^-(10^100), is then as quick to draw as one at 1e-1000: about 40 ms in 4K on a laptop,
planning included.

This is the fourth note. It builds on the [ladder](anywhere.md) and on the
[camera that moves](infinite-zoom.md).

## The map

Next to a copy of period $p$, around a point $c_0$ of it, the orbit of 0 comes back close to
0 every $p$ iterations, and in the unit $u = A w$ that return is

$$u \to u^2 + C, \qquad C = c + AD\,(\text{point} - c_0),$$

up to a relative error $\varepsilon \approx 1/|A|$ (Douady and Hubbard's renormalisation).
$|AD|$ is how many times smaller the copy is, and $|A|$ about its square root: for a copy of
size 1e-1000, $\varepsilon$ is 1e-500. No float32, and no eye, tells the difference.

So a camera that enters a copy takes $C$ for its coordinate. It sheds a depth, an angle and
a factor $p$ on the iterations, all known in closed form, and its digits are short again. In
the plane of $C$ there are copies too. The camera carries a list of them, its *levels*
([`level.ts`](../src/core/level.ts), [`nest.ts`](../src/core/nest.ts)). It enters one below
1e-1050 the first time, below 1e-210 in its own plane after that, and comes back out when it
zooms out.

## Is it still the Mandelbrot set?

Two maps that differ by $\varepsilon$ do not have their details in the same places. In a view
1e-2000 high inside a copy whose $\varepsilon$ is 1e-500, the picture around a given value of
$C$ is not the one the true set has there: it has moved away. What is claimed is this: *the
picture is that of the true set around another point, the one that has the same address.*

The reason. Put a parameter $t$ in front of the difference, $u^2 + C + t\,h(u, C)$, and let
$t$ go from 0 to 1. The centres of the copies, and the points where the orbit of 0 is
eventually periodic, move analytically with $t$ and never meet. By the $\lambda$-lemma (Mañé,
Sad and Sullivan, 1983) the closure of them all, the boundary of the set, moves with them by
a quasiconformal map. Since $t$ could go as far as $1/\varepsilon$, the distortion at $t = 1$
is of order $\varepsilon$; and a map that is quasiconformal with a distortion $1 +
O(\varepsilon)$ is within $O(\varepsilon \log 1/\varepsilon)$ of a similarity in *every*
view, however small. This is an argument and not a complete proof: we have not written down
the domains.

It can be tested, and that is what the references below do.

## What surrounds a copy

A pixel with $|u| > 2$ leaves the copy. Outside a copy is not empty: that is where its arms
are, and the copies on them. The pixel goes on in the plane outside from $w = u / A$. A few
more turns of $u^2 + C$, until $w^2$ is large enough for the return to be something else,
then the rungs of the ladder that start from there: they are part of the level, at most a few
hundred polynomials.

It leaves that plane in turn, into the next one out. An iteration of one level is worth
$1/p$ of one inside, less than a thousandth: three levels are enough for the picture, and the
cost does not depend on how many there are.

One detail took a while. At the tip of the set, $c = -2$, a pixel leaves at $|z| = 2$ plus
something far below a float32. For the last plane that is the end of the story; inside a
copy it says where the pixel goes next. There the polynomials go on a little past 2.

**Zooming into it.** Seen from inside, a view of the surroundings is one whose image leaves
the copy as a dot. The first polynomial follows it out, through as many levels as it takes
([`outside.ts`](../src/core/outside.ts)). The camera follows too: back into the plane
outside while the view is not far in; further down, into the Julia set of its $c$ in that
plane, which is what the view looks like by then, and where every point can be zoomed into
without a bottom.

## Straight to a copy at any depth

Take five copies between 1e-80 and 1e-300, found in half a second in a worker. Put them one
inside the other: their depths add up. With the right number of each, the last one fills the
view at the depth asked for ([`chain.ts`](../src/core/chain.ts)).

| View height | Copies, one in the other | Iterations of one turn | A 4K frame from nothing |
|---|---|---|---|
| 1e-1000 | 9 | 10^29 | 62 ms |
| 1e-5000 | 29 | 10^105 | 54 ms |
| 1e-650452 | 3,837 | 10^13960 | 45 ms |
| 10^-1,000,000 | 5,899 | 10^21462 | 42 ms |
| 10^-1,000,000,000 | 9,983,125 | 10^31,724,626 | 50 ms |
| 10^-(10^100) | about 10^98 | | 41 ms |

One round on an Apple M5 Pro, the search for the five copies (0.4 s) left out. Past 15 digits
the depth itself is rounded: the size of a copy is known to that many.

## Colours

A turn of a copy is $p$ iterations at once. The colours used to count iterations, and a zoom
inside a copy flashed: from one frame to the next, 0.2 factors of two apart, the picture
changed by up to 82 levels out of 255 once the zoom itself was taken out. The time is
now told by the orbit ([`pace.ts`](../src/core/pace.ts)): a *record* is an iteration where the
image is larger, next to its distance to 0, than ever before; inside a copy they come once
in a turn. The origin of the colours goes from record to record, averaged over a few factors
of two, in units that are those of the plane the image is in. The same measure now gives 3
levels in the median and 34 at most, on the approach to a copy, and 0.1 for the frame where the
camera enters it.

## Evidence

**Against exact iteration.** The views marked ‡ are drawn from inside. For the first five the
camera enters the copy that the reference is about. The last two are drawn from an address
alone, two and three copies one in the other. The reference has the point of the plane with
that address, all its digits, worked out separately
([`deep_reference.py`](../scripts/deep_reference.py)), and every pixel iterated from 0 in
exact integers.

| View | Height | Iterations of a turn | Interior flips | Misplaced | Bias |
|---|---|---|---|---|---|
| copy_29‡ | 1e-29 | 197 | 0 | 0.27% | 0 |
| copy_55‡ | 1e-55 | 2,314 | 0 | 1.90% | 0 |
| copy_115‡ | 1e-115 | 2,627 | 0 | 0.09% | 0 |
| copy_351‡ | 1e-351 | 31,251 | 0 | 0 | 0 |
| nested_56‡ | 1e-56 | 953 | 0 | 3.13% | 0 |
| inside_70‡, address of 2 copies | 1e-67 | 1,380 | 0 | 0.68% | 0 |
| inside_101‡, address of 3 copies | 1e-101 | **63,480** | 0 | 2.19% | 0 |

Drawn directly from its digits, the last view has 2.19% of misplaced pixels as well.

**What it found.** Four copies of copies, of total periods from 634,887 to 1,630,300, were
drawn both ways and compared with each other. On the first the two disagreed, and exact
iteration of ten pixels said which was right: the levels. The direct method gave up following
a rung after 1,200 passages near 0 without progress, when a copy of a copy may need more. It
is fixed, and the two agree on all four. The deepest views cannot be compared with anything; the claim about them
rests on the argument above, and on these.

**The camera.** Tests take it in and out of copies, sideways too, and check that the picture,
colours included, stays the same ([`level.test.ts`](../tests/level.test.ts)).

## Limits

- An address is not a position. The first thousand decades are exact digits; past them the
  camera knows which copies it is in, and the coordinates that another program would need are
  not computed. Nor can a location of theirs be opened at such depths, other than from its
  digits.
- In the Julia set outside a copy there are no small copies to visit any more, as past every
  crossing.
- When the camera follows the image of a view out of several copies in a row, the palette may
  jump: by more than 10 levels in 3 passages out of 98, in simulated walks.

## What is known, and what we did not find

Renormalisation is a classic of the theory, tuning too: a copy inside a copy is a product of
two centres. Several programs iterate $u^2 + C$ inside a copy; NanoMB2 (knighty) chains one
polynomial per copy. All those we know of start from the digits of the place. We did not find
one that lets go of them and moves its camera from copy to copy; the search was short, and
the main forum of the field could not be read: take it as "not that we know of".
