/*
 * BRANDING – colors, logos, font and network logos for the site and the crew sheets.
 * Edit this file (and drop image files into /media) to re-brand. No code changes needed.
 * Image paths are relative to the site root, e.g. 'media/brand/logo.png'. PNG (transparent) or SVG work best.
 */
window.CREW_BRAND = {
  // Name in the header, browser tab and crew sheets. Leave '' to use SITE_NAME from js/config.js.
  siteName: '',

  // Your logo: shown in the top bar and the top-left of every crew sheet. '' = none.
  logo: 'media/networks/baylorvision.png',                      // e.g. 'media/brand/logo.png'
  // Optional second logo on the top-right of crew sheets (e.g. conference or school mark). '' = none.
  sheetLogoRight: '',            // e.g. 'media/brand/conference.png'
  // Optional browser-tab icon. '' = the default red dot.
  favicon: 'media/brand/baylorlogo.png',                   // e.g. 'media/brand/favicon.png'

  colors: {
    header: '#154734',           // top bar, crew headers in the editor
    headerHover: '#FFB81C',      // top-bar hover / active link
    headerText: '#ffffff',
    accent: '#FFB81C',           // buttons, links, "you" chips
    accentText: '#000000',
    background: '#f3f5f9',       // page background
    liveDot: '#ff4d4d',          // the dot before the site name (hidden when a logo is set)
    sheetBar: '#000000',         // section bars on the crew sheet (screen and print)
    sheetBarText: '#ffffff',
    sheetRule: '#000000'         // line under the crew sheet header
  },

  font: {
    family: '',                  // e.g. "'Barlow', sans-serif". '' = system font
    googleFontsUrl: ''           // e.g. 'https://fonts.googleapis.com/css2?family=Barlow:wght@400;600;700&display=swap'
  },

  // Network logos on crew sheets. The key is matched (ignoring case and spaces) against the
  // NETWORK column of the Master Schedule. If the file is missing, the network name shows as text.
  networkLogoHeight: 44,         // pixels on the crew sheet
  networkLogos: {
    'ESPN+': 'media/networks/espnplus.png',
    'ESPN': 'media/networks/espn.png',
    'ESPN2': 'media/networks/espn2.png',
    'ESPNU': 'media/networks/espnu.png',
    'ESPN/2': 'media/networks/espn.png',
    'ESPN2/U': 'media/networks/espn2.png',
    'FS1': 'media/networks/fs1.png',
    'CBS': 'media/networks/cbs.png',
    'CBSSN': 'media/networks/cbssn.png',
    'TNT': 'media/networks/tnt.png',
    'STREAM': 'media/networks/baylorvision.png',
    'Videoboard Only': 'media/networks/baylorvision.png'
  }
};
