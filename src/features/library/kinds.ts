import {
  BookOpenIcon,
  CodeXmlIcon,
  FileArchiveIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  MailIcon,
  MusicIcon,
  PresentationIcon,
  SheetIcon,
  VideoIcon,
  type LucideIcon,
} from "lucide-react";

import { formatOf, type Format } from "./formats/kinds";

const icons: { [K in Format]: LucideIcon } = {
  audio: MusicIcon,
  email: MailIcon,
  html: CodeXmlIcon,
  image: ImageIcon,
  markdown: FileTextIcon,
  notebook: BookOpenIcon,
  pdf: FileTextIcon,
  sheet: SheetIcon,
  slides: PresentationIcon,
  text: FileTextIcon,
  video: VideoIcon,
  word: FileTextIcon,
};

export const iconOf = (name: string, type?: string) => {
  const format = formatOf(name, type);
  if (format) return icons[format];
  return /\.(?:zip|t?gz|tar|7z|rar)$/i.test(name) ? FileArchiveIcon : FileIcon;
};
