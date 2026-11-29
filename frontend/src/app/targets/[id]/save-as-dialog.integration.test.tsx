// S3-003: Save As from the workspace header. MSW plays the backend; a small sidebar
// stand-in lists the targets with useTargets, as the app shell does, so the test also
// checks that the sidebar shows both the original and the copy.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  API,
  apiErrorResponse,
  fireEvent,
  http,
  jsonResponse,
  queryWrapper,
  render,
  screen,
  server,
  target,
  waitFor,
  within,
} from "@/test";

const showToast = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (message: string) => showToast(message) } }));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }),
}));

import { useTargets } from "@/lib/hooks/use-targets";
import { SaveAsButton, copyName } from "./_components/save-as-dialog";

const ORIGINAL = target({ id: "target-1", name: "Joe's Pizza" });
const COPY = target({ id: "copy-1", name: "Mom's spot" });
const COPY_URL = `${API}/api/v1/targets/${ORIGINAL.id}/copy`;
const LIST_URL = `${API}/api/v1/targets`;

function Sidebar() {
  const { targets } = useTargets();
  return (
    <nav aria-label="Targets">
      <ul>
        {targets?.map((t) => (
          <li key={t.id}>{t.name}</li>
        ))}
      </ul>
    </nav>
  );
}

// The backend: the list (the copy appears once it is saved) and POST …/copy
// answering `copy`.
function backend(copy: (body: unknown) => Response | Promise<Response>) {
  const calls = { copied: [] as unknown[] };
  server.use(
    http.get(LIST_URL, () =>
      jsonResponse({ items: calls.copied.length ? [COPY, ORIGINAL] : [ORIGINAL] }),
    ),
    http.post(COPY_URL, async ({ request }) => {
      calls.copied.push(await request.json());
      return copy(calls.copied.at(-1));
    }),
  );
  return calls;
}

async function openDialog() {
  render(
    <>
      <Sidebar />
      <SaveAsButton target={ORIGINAL} />
    </>,
    { wrapper: queryWrapper(() => {}) },
  );
  await screen.findByText("Joe's Pizza");
  fireEvent.click(screen.getByRole("button", { name: "Save As" }));
  const dialog = await screen.findByRole("dialog", { name: "Save as a new analysis" });
  return { dialog, field: within(dialog).getByLabelText<HTMLInputElement>("Name") };
}

// hidden: true because an open modal hides the rest of the page from assistive tech.
function sidebarNames() {
  const sidebar = screen.getByRole("navigation", { name: "Targets", hidden: true });
  return within(sidebar)
    .queryAllByRole("listitem", { hidden: true })
    .map((item) => item.textContent);
}

describe("Save As", () => {
  beforeEach(() => {
    push.mockClear();
    showToast.mockClear();
  });

  it("suggests a name and says Q&A history isn't copied", async () => {
    backend(() => jsonResponse(COPY, 201));
    const { dialog, field } = await openDialog();

    expect(field.value).toBe("Copy of Joe's Pizza");
    expect(dialog.textContent).toContain("The copy starts with the same reviews.");
    expect(dialog.textContent).toContain("Q&A history isn't copied");
  });

  it("saves the copy, refreshes the sidebar, shows a toast and opens the copy", async () => {
    const calls = backend(() => jsonResponse(COPY, 201));
    const { field } = await openDialog();

    fireEvent.change(field, { target: { value: "Mom's spot" } });
    fireEvent.click(screen.getByRole("button", { name: "Save copy" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/targets/copy-1"));
    expect(calls.copied).toEqual([{ name: "Mom's spot" }]);
    expect(sidebarNames()).toEqual(["Mom's spot", "Joe's Pizza"]);
    expect(showToast).toHaveBeenCalledWith("Saved as a new analysis.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a bad name shows the backend's message under the field and keeps the dialog open", async () => {
    backend(() =>
      jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Please fix the highlighted fields.",
            details: [{ field: "name", message: "The name needs at least one letter or number." }],
          },
        },
        422,
      ),
    );
    const { dialog, field } = await openDialog();

    fireEvent.change(field, { target: { value: "!!!" } });
    fireEvent.click(screen.getByRole("button", { name: "Save copy" }));

    const message = await within(dialog).findByRole("alert");
    expect(message.textContent).toContain("The name needs at least one letter or number.");
    expect(field.value).toBe("!!!");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(message.id);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(push).not.toHaveBeenCalled();
    expect(sidebarNames()).toEqual(["Joe's Pizza"]);
  });

  it("another failure shows one readable message", async () => {
    backend(() => apiErrorResponse(404, "NOT_FOUND", "Target not found."));
    const { dialog } = await openDialog();

    fireEvent.click(screen.getByRole("button", { name: "Save copy" }));

    expect((await within(dialog).findByRole("alert")).textContent).toContain("Target not found.");
  });

  it("Cancel sends nothing, and the next open starts from the suggested name", async () => {
    const calls = backend(() => jsonResponse(COPY, 201));
    const { field } = await openDialog();

    fireEvent.change(field, { target: { value: "Something else" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.copied).toEqual([]);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save As" }));
    const reopened = await screen.findByRole("dialog");
    expect(within(reopened).getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Copy of Joe's Pizza",
    );
  });

  it("stays open and locked while saving", async () => {
    let finish = () => {};
    backend(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(jsonResponse(COPY, 201));
        }),
    );
    const { dialog, field } = await openDialog();

    fireEvent.click(screen.getByRole("button", { name: "Save copy" }));

    const saving = await within(dialog).findByRole("button", { name: "Saving…" });
    expect(saving.hasAttribute("disabled")).toBe(true);
    expect(field.disabled).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBe(dialog);

    finish();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/targets/copy-1"));
  });
});

describe("copyName", () => {
  it("never suggests a name over the 200-character limit", () => {
    expect(copyName("Joe's Pizza")).toBe("Copy of Joe's Pizza");
    expect(copyName("x".repeat(250))).toHaveLength(200);
  });
});
