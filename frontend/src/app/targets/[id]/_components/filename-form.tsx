"use client";

// The "Save as" row shown after the user picks a file to export: the suggested name, which
// they can change, then Save or Cancel. Used by the Export menu and the story format menu.
import { useId, useState } from "react";
import { Button } from "@/app/_components/ui/button";
import { Input } from "@/app/_components/ui/input";

export function FilenameForm({
  suggestedName,
  onSave,
  onCancel,
}: {
  suggestedName: string;
  onSave: (typedName: string) => void;
  onCancel: () => void;
}) {
  const inputId = useId();
  const [filename, setFilename] = useState(suggestedName);

  return (
    <form
      className="flex w-full flex-wrap items-center justify-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(filename);
      }}
    >
      <label htmlFor={inputId} className="text-sm text-muted-foreground">
        Save as
      </label>
      <Input
        id={inputId}
        value={filename}
        onChange={(event) => setFilename(event.target.value)}
        className="w-72"
        autoFocus
      />
      <Button type="submit">Save</Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}
