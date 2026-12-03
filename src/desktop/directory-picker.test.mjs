import assert from "node:assert/strict";
import test from "node:test";
import {
  DIRECTORY_PICKER_PROPERTIES,
  DIRECTORY_PICKER_TITLE,
  createDirectoryPicker,
  pickerDefaultPath,
} from "./directory-picker.mjs";

const HOME = "C:\\Users\\Ada";
const PROJECT = "C:\\Users\\Ada\\code\\harbor-notes";
const OTHER = "C:\\Users\\Ada\\code\\tide-tables";
const GONE = "C:\\Users\\Ada\\code\\deleted";

/**
 * A picker over a fake dialog that records the options it was shown and replays the given answers.
 * @param {{ current?: string | null, existing?: string[], answers?: import("./directory-picker.mjs").PickerResult[] }} [setup]
 */
function fakePicker({ current = null, existing = [HOME, PROJECT, OTHER], answers = [] } = {}) {
  /** @type {import("./directory-picker.mjs").PickerOptions[]} */
  const shown = [];
  /** @type {{ current: string | null }} */
  const state = { current };
  const picker = createDirectoryPicker({
    showOpenDialog: async (options) => {
      shown.push(options);
      return answers.shift() ?? { canceled: true, filePaths: [] };
    },
    currentDirectory: () => state.current,
    homeDirectory: () => HOME,
    isDirectory: (candidate) => existing.includes(candidate),
  });
  return { picker, shown, state };
}

test("pickerDefaultPath takes the first existing folder and skips empty or missing ones", () => {
  const isDirectory = (/** @type {string} */ candidate) => candidate !== GONE;
  assert.equal(pickerDefaultPath([null, "", GONE, OTHER, HOME], isDirectory), OTHER);
  assert.equal(pickerDefaultPath([undefined, GONE], isDirectory), undefined);
});

test("the dialog opens in the current project's folder", async () => {
  const { picker, shown } = fakePicker({ current: PROJECT });
  assert.equal(await picker.choose(), null);
  assert.deepEqual(shown, [{ title: DIRECTORY_PICKER_TITLE, properties: DIRECTORY_PICKER_PROPERTIES, defaultPath: PROJECT }]);
});

test("in General chat it opens in the folder picked last, else in home, never in Downloads", async () => {
  const { picker, shown } = fakePicker({ answers: [{ canceled: false, filePaths: [OTHER] }] });
  assert.equal(await picker.choose(), OTHER);
  assert.equal(await picker.choose(), null);
  assert.deepEqual(shown.map((options) => options.defaultPath), [HOME, OTHER]);
});

test("a cancelled dialog keeps the last pick, and a folder that has gone is skipped", async () => {
  const { picker, shown, state } = fakePicker({ answers: [{ canceled: false, filePaths: [OTHER] }] });
  await picker.choose();
  await picker.choose();
  state.current = GONE;
  await picker.choose();
  assert.deepEqual(shown.map((options) => options.defaultPath), [HOME, OTHER, OTHER]);
});

test("with no usable folder the OS chooses, and only a single picked folder is returned", async () => {
  const { picker, shown } = fakePicker({
    existing: [],
    answers: [{ canceled: false, filePaths: [PROJECT, OTHER] }, { canceled: true, filePaths: [PROJECT] }],
  });
  assert.equal(await picker.choose(), null);
  assert.equal(await picker.choose(), null);
  assert.equal("defaultPath" in shown[0], false);
});
