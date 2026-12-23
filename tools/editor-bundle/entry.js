// See package.json. Exposes only what assets/js/editor.js uses.
import { Editor, Node, mergeAttributes } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";

window.MskTiptap = { Editor, Node, mergeAttributes, Placeholder, StarterKit };
