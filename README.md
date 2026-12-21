# No Strings On Me

A cut-out cartoon studio for the iPad and Apple Pencil. Draw or import characters, cut them into moving parts, then perform them like puppets. Add a voice and the mouths lip-sync automatically, whether a character faces you or is seen from the side. Eyes blink by themselves and look where you point; eyebrows raise, lower and furrow when you move them.

It runs entirely in the browser (no server, no account). Projects are saved on the device automatically.

## Use it on an iPad

1. Open the GitHub Pages site in Safari.
2. Tap **Share → Add to Home Screen**. It then opens full screen like an app and works offline.

## How it works

The app has three modes, selected at the top:

**Draw**
- Brush (Pencil pressure), filled shapes, line, rectangle, ellipse, eraser, colour picker and transform.
- **Curve (Bézier) tool**: tap for a sharp point, press and drag for a curved point. Tap the first point to close the shape (it fills in), or tap the last point again to finish a line. Drag points and handles to adjust, tap the line to add a point, and tap an existing curve later to edit it again.
- Import a photo or drawing (the picture button, or drag and drop). If it sits on a plain background, the app offers to remove it.
- Everything is on **layers**, as in Photoshop: hide, lock, reorder, duplicate, set opacity. Drawing only touches the selected layer and part, so you never have to move other things out of the way. "Dim other layers" helps you focus.
- Two fingers pan and zoom. Once the Pencil is used, fingers stop drawing (palm rejection); turn on "Finger draws too" if you want them to.

**Rig**
- **Cut tool**: draw a lasso around an arm, leg or head to make it a separate moving part. The joint is placed where the part meets the body, and you can drag it to adjust. Name the part with one tap.
- **Circle (wheels)**: draw a circle around a wheel. It becomes a part that rolls when the car moves (or spins all the time).
- **Joint tool**: drag the dot a part rotates around.
- **Mouth tool**: tap a face to place a talking mouth, then drag to move or resize it. Choose a style and colours.
- **Side-view faces**: for a character drawn in profile, tap near the front edge of the face (by the chin). The app sees the face looks to one side and puts a side-view mouth on the edge, opening like a jaw. **Front / ◀ Side / Side ▶** in the bar above (or **Faces** in the Properties panel) switches it. A side mouth dropped near the edge snaps onto it. Flipping the drawing or tapping **Turn around** mirrors it too.
- **Eyes tool**: tap each eye white. The app finds its outline, pupil and eyelid colour. Where it can't find an eye white (bare skin, a photo), it puts a ready-made eye that you can drag to move or resize from its edge. Eyes then **blink by themselves** at random times, at least 5 seconds apart, and each character gets its own timing. Set the blink gap, pupil size and colours, or turn blinking off, under Eyes in Properties.
- **Eyebrows tool**: tap each eyebrow you drew and it becomes movable. Or tap the face where a brow should go for a ready-made one, or use **Add above the eyes**. Drag a brow to move it, and drag an end of a ready-made one to tilt or resize it. Eyebrows never move by themselves.
- "Attached to" in the Properties panel sets which part each part hangs from (forearm → upper arm → body).

**Animate**
- Drag any part to pose it. Use **several fingers to move several limbs at once**.
- Modes: Auto (limbs rotate at their joints, the body moves the whole character), Rotate, Move, Squash and Reach (IK: drag a hand and the whole arm follows).
- Press **Rec**. After the countdown, perform the motion live. Record again to layer more motion on other parts: earlier passes are kept. Record at ½× or ¼× speed for precise moves.
- **Where the eyes look**: the orange ◎ between a character's eyes is the gaze focal point. Drag it and both pupils follow together, always staying inside the eyes. Drop it back on the eyes (or tap **Look ahead**) to look straight ahead, which is the default. In **Look** mode, tapping or dragging anywhere sets where the selected character looks. Both work while recording too.
- **Eyebrows**: the purple pad above a character's head moves both brows together. Drag up or down to raise or lower them, right to furrow (angry), left for worried. It sits well above the eyes' ◎, so the two controls never crowd each other. In **Brows** mode, dragging anywhere does the same; **Relax brows** returns them to neutral. Raise and Furrow sliders in Properties give exact values.
- Keys appear on the timeline. Drag them to retime, tap to select, or type exact values in Properties. Look keys and eyebrow keys have their own "◎ look" and "⌒ brows" rows (hollow = straight ahead / neutral). Onion skin shows the neighbouring frames.

**Voices and lip-sync**
- Tap the **mic** to record a voice while the scene plays, or **♪** to import audio. Each clip is analysed and the character that talks gets mouth shapes matched to the sound. Change "Who talks" on the clip.

**Watch**
- The orange **Watch** button plays the cartoon full screen with sound from the start, like a slideshow. Tap the picture to pause, drag the bar to jump, and press × (or Esc) to go back.

**Export**
- Menu → Export video (MP4 where supported, with sound), a single frame as PNG, or every frame as PNGs in a .zip.
- Menu → Save project file for a backup you can open on another device.
- Menu → Library: built-in characters (including a kid drawn side-on who talks in profile), a car and a background, plus anything you save from the Layers panel.

## Development

Plain HTML, CSS and JavaScript modules. No build step. Serve the folder with any static server, for example:

```bash
python3 -m http.server 8000
```
