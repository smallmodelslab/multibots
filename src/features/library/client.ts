import type { LibraryCommands } from "../../shared/features/library";
import { featureClient } from "../data";

export const library = featureClient<LibraryCommands>("library");
