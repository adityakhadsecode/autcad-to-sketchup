"""Search ranges of the detection, in millimetres.

They limit what is considered at all, so that a corridor is not taken for a thick wall. They are
never used as a value: every thickness and width in the result is measured in the drawing.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class DetectionSettings:
    min_wall_thickness: float = 40.0
    max_wall_thickness: float = 650.0
    #: A gap in a wall without a door or window is an opening up to this width.
    max_plain_opening: float = 3000.0
    #: Doors and windows can be wider.
    max_opening: float = 8000.0
    min_opening: float = 300.0
    #: Radius of a door swing.
    min_door_leaf: float = 350.0
    max_door_leaf: float = 1700.0
    #: Lines that miss each other by less than this were meant to meet.
    snap: float = 15.0
    #: Lines this close together are the same line drawn twice.
    same_line: float = 3.0
    #: Distance between the lines of a stair.
    min_tread: float = 180.0
    max_tread: float = 450.0
    min_column: float = 100.0
    max_column: float = 2000.0
    #: How often lines of furniture may touch or cross each other in one drawing.
    max_furniture_contacts: int = 200_000
    #: The shorter side of a piece of furniture.
    min_furniture: float = 120.0
    #: Loose shapes narrower than this belong to what they touch, if there is anything.
    min_loose_furniture: float = 300.0
    #: Shapes that fill a rectangle of up to this length together, like the parts of a sofa.
    max_joined_furniture: float = 3200.0
    #: What is wider than this on both sides is an area with furniture, not a piece of it.
    max_furniture: float = 4000.0
    #: Lines that end at walls enclose a counter or a wardrobe up to this depth and length.
    max_built_in: float = 1000.0
    max_built_in_length: float = 10_000.0
