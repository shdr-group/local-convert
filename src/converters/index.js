// Loads every converter module; each one registers itself.
// To add a converter: create a file in this folder and import it here.
// Order matters only as a tie-breaker when two converters handle the same pair.

import './image.js';
import './heic.js';
import './tiff.js';
import './pdf-tools.js';
import './pdf-render.js';
import './table.js';
import './text.js';
import './data.js';
import './docx.js';
import './archive.js';
import './media.js'; // stage 2, beta
