import file from "../../region/region.json";
import type { RegionFile } from "./region-schema";

// The region this build is for: its names, words and F3 ids. Every screen reads
// them from here. The repo holds the example, and a deploy puts the region's own
// file over it before the build (scripts/region/overlay.sh). The schema is
// imported as a type only, so zod stays out of the browser. The file is checked
// when it is pushed and again when it is pulled.
export const region = file as unknown as RegionFile;
