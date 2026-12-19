import { mountViewer } from '@file-viewer/web';
import { spreadsheetRenderer } from '@file-viewer/renderer-spreadsheet';
import { presentationRenderer } from '@file-viewer/renderer-presentation';

window.YunShenOfficeViewer = {
  mountViewer,
  renderers: [spreadsheetRenderer, presentationRenderer]
};
