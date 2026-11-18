/**
 * What the template compiler notes about one attribute of the tag it is
 * reading: the text the template wrote as its value, whether the value
 * holds a `${…}`, and the template text just before the first one, for
 * an error message. Only a tag's first attribute of each name is noted,
 * since a browser keeps the first and ignores the rest.
 */
export type TagAttributeRecord = {
    readonly valueText: string;
    readonly holdsValue: boolean;
    readonly nearbyText: string;
};
