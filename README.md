# VPXShadows

Make a shadow layer for a Visual Pinball X table, right in the browser.

Open a `.vpx` file and VPXShadows finds the table's lamps, posts, bumpers, targets and walls, works out the shadows they would cast, and shows them over the playfield art. Adjust what you like, then export a PNG to use in your table. Tables are never uploaded; everything happens on your computer.

## Run it

There is nothing to install or build, but browsers will not load the page straight from disk, so serve this folder:

```
python3 -m http.server 8080
```

Then open http://localhost:8080. Any static web host works too, including GitHub Pages. It needs a browser with WebGL 2.

## Use it

1. Open a `.vpx`, or the `.zip` it came in.
2. Check the list. Doubtful objects, such as bonus lights or anything under the apron, are switched off with the reason shown.
3. Adjust brightness, spread, shadow strength (the opacity of the whole image) and blur (a Gaussian blur that softens edges and rounds corners). Move, add or delete objects as needed.
4. Export the PNG, import it in the VPX editor, and put it on a flasher just above the playfield, with the corners shown in the app. The flasher's own opacity multiplies the shadow strength, so start with it at 100.

Save your work as a `.shadow` file to come back to it later. Open one while its table is open to see it over the playfield. There are some to try in `examples`.

## How it works

Everything that crosses the height of the ball's center (25 units) counts as an obstacle. Table objects such as walls and targets are used directly. Posts and other meshes are sliced at that height to get their outline.

For every pixel, the renderer adds up the light arriving from each lamp. It tests several points across each bulb, so a pixel that can see only part of the bulb gets part of its light. That is what makes shadow edges soft. The work is done in a WebGL shader.

### Limits

- Rubbers, ramps, gates and spinners are not imported.
- The model is flat: an obstacle's height does not change its shadow.
- Flippers cast shadows from their resting position.

## Code

| File | Purpose |
|---|---|
| `js/cfb.js`, `js/vpx.js`, `js/zip.js` | Read the table file |
| `js/mesh.js`, `js/detect.js` | Find lamps and obstacles |
| `js/geometry.js` | Shapes shared by the other files |
| `js/renderer.js` | Draw shadows on the GPU |
| `js/shadowfile.js` | Read and write `.shadow` files |
| `js/app.js` | The editor |

Run the tests with `npm test` (Node 20 or later). The import test compares an imported table with a hand-made file. It is skipped unless `Airport (Gottlieb 1969) 1.4.vpx.zip` is in a `tables` folder, which git ignores.

## History

VPXShadows replaces [ShadowDrome](https://github.com/EngineersNeedArt/ShadowDrome), a Mac app where every lamp and obstacle had to be entered by hand. It opens ShadowDrome's `.shadow` files.

## License

MIT. See [LICENSE](LICENSE).

VPXShadows was made for the pinball community to use freely, so please don't use the code to make money. This is a request, not a condition of the license.
