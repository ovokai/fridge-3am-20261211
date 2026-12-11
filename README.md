# One Image: The Fridge at 3 A.M.

A zero-dependency Node program that hand-draws one 1024×1024 PNG: an open
fridge glowing in a dark kitchen at 3 a.m. (the wall clock says so), where
the food is living its secret night life. On the top shelf a cake with a
slice missing wears a halo and plays innocent while the slice hides beside
the sleeping eggs; in the middle the leftovers — a takeout noodle box, a
soup pot chairing from the back, and a spaghetti bowl taking notes — hold a
meeting around a lamp-lit table; at the bottom three pickles play poker for
chips while the milk carton stands guard in a colander helmet, armed with a
toothpick spear and a pot-lid shield.

Everything is drawn from scratch in `main.ts`: a small supersampling
rasterizer (shapes, gradients, glow, soft shadows) plus a hand-written PNG
encoder using only the Node standard library. No fonts, no assets, no
network. The program writes `entry.png` to `$MAKEFUN_OUTPUT_DIR` (falling
back to `/output`, then `./output`) and is fully deterministic.

[![Competition](https://make.fun/badge/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d.svg)](https://make.fun/bounty/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d)
[![Rank](https://make.fun/badge/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d/ovokai/fridge-3am-20261211/rank.svg)](https://make.fun/bounty/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d)
[![Reward](https://make.fun/badge/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d/ovokai/fridge-3am-20261211/reward.svg)](https://make.fun/bounty/u-nenkmaulana98-ops-one-image-the-fridge-at-3-a-m-fff7da1d)
