// Both values are public by design (every visitor's browser can see them).
// Secrets such as the GitHub token belong in Apps Script, see apps-script/README.md.
window.MSK_EDITOR_CONFIG = {
  // Web app URL of apps-script/Code.gs, ends in /exec
  apiUrl: "",
  // OAuth client ID, ends in .apps.googleusercontent.com
  googleClientId: ""
};
