import type { Upload } from "@wrkrsh/multibots-runtime";

// A file the user picked, as a command carries it.
export const upload = (file: File) =>
  new Promise<Upload>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () =>
      done({
        data: String(reader.result).slice(
          String(reader.result).indexOf(",") + 1,
        ),
        name: file.name,
        type: file.type,
      });
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(file);
  });
