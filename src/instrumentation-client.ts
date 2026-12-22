import { savedNavigation } from "@/lib/offline/saved-navigation";

/** Every navigation the router starts, from a link or from code; a refresh is not one. */
export function onRouterTransitionStart(url: string, type: "push" | "replace" | "traverse") {
  void savedNavigation.start(url, type);
}
