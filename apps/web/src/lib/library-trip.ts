/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
// Keep one return trip in this tab, independent of the directory request's lifetime.
type Trip = { owner: string; query: string; platform: string };
let trip: Trip | undefined;

export function libraryTrip(owner: string) {
  return trip?.owner === owner ? trip : undefined;
}

export function rememberLibraryTrip(value?: Trip) {
  trip = value;
}
