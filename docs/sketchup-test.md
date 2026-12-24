# Test in SketchUp

The exported files follow the rules that SketchUp is known to have, and other programs read them correctly.
Whether SketchUp does what we expect can only be seen in SketchUp. This takes about ten minutes.

**File.** Upload `samples/apartment.dxf`, enter Storey 3000, Doors 2100, Window sills 900, Window tops 2100 and
Floor slab 150, create the 3D model, and choose Export › Download DAE.

**Import.** File › Import, select the file, and leave the options as they are.

| Check | How | Expected |
|---|---|---|
| Accepted | | No message about an invalid file |
| Size | Tape measure over the outside | 12.00 × 9.00 m, 3.15 m high with the floor slab |
| Upright | | The floor is at the bottom, and the axes are parallel to the walls |
| Separate | Double-click the building, then a kind, then an element | 4 external walls, 4 internal walls, 5 columns, 1 floor, each its own component |
| Closed | Entity Info of an element | "Solid Component" with a volume. Floor 16.2 m³, each column 0.27 m³ |
| Faces | Look at a wall with a window | No diagonal lines on flat faces, and nothing missing around the window |
| Colours | | Four materials. External and internal walls differ a little |
| Editable | Push/Pull on the end of a wall | Only this wall changes |
| Names | Outliner | Expected to be lost, "Component#1" and so on. Tell us if they are not |

Then the same with the GLB file, where the edition can import it. Two questions are open there: are there diagonal
lines on the faces, and are the names kept? If the names are kept and there are no lines, GLB is the better choice for
these editions.

**Stairs.** Repeat it with `samples/house.dxf` (in metres): Storey 2.6, Doors 2.1, Window sills 0.9, Window tops 2.1,
Stairs climb 2.8 and Stair slab 0.15. Expected: two flights and a landing, each its own component, steps of 175 mm, and no
gaps where the flights meet the landing.

**Materials.** In the same project, choose Brick for the external walls and Concrete for the floors in the 3D view, select
the stair and choose Timber, then export again. Expected: these three and "Internal_wall" in the Materials panel of the
model, with the colours of the 3D view, each on the right elements. Change the colour of Brick in SketchUp: all external
walls follow.

**Roof.** In the same project, choose Roof › Gable, Pitch 35, Thickness 0.2 and Overhang 0.5, set Floor slab 0.2, and
export again. Expected: 10.0 × 8.5 × 5.67 m in total, one roof of 20.75 m³ that is a solid component without diagonal
lines on its slopes, and two outer walls that go up to it in a point, each still one component.

**Curved walls.** Repeat it with `samples/pavilion.dxf`: Storey 3000, Doors 2100, Window sills 900, Window tops 2100 and
Floor slab 200. Expected: 10.2 × 6.2 × 3.2 m in total, seven walls and a floor, each a solid component, and the window in
the round end is open. Please note whether the round walls look smooth or show an upright line every 20 cm or so. If
they do, "Soften Edges" on the wall hides them, and we should do that in the file.

**Furniture.** Go back to `samples/apartment.dxf`. Under Heights, enter Beds 550, Sofas 800, Toilets 780 and Other furniture
740, and export again. Expected: five more components. A bed is 1800 × 2000 × 550 mm and 1.66 m³, the sofa
2200 × 900 × 800 mm. The pillows of both beds are at the top, as seen in the plan. Each piece moves by itself.

**Please note** the edition and version of SketchUp, the system, and a screenshot of anything unexpected.

A second test with a real plan is worth more than the sample: walls that do not meet exactly are where faces would
go missing.
