/**
 * The single unicode box-drawing glyph set shared by `BoxRenderer` and
 * `TableRenderer`, so framed console output always matches visually.
 */
export const BoxDrawingCharacters = {
    Horizontal: "─",
    Vertical: "│",
    TopLeft: "╭",
    TopRight: "╮",
    BottomLeft: "╰",
    BottomRight: "╯",
    TeeDown: "┬",
    TeeUp: "┴",
    TeeRight: "├",
    TeeLeft: "┤",
    Cross: "┼",
} as const;

export type BoxDrawingCharacters = (typeof BoxDrawingCharacters)[keyof typeof BoxDrawingCharacters];
