/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
const denied = 'geolocation=(), accelerometer=(), gyroscope=(), magnetometer=(), usb=(), serial=(), hid=()';
export const defaultDevicePolicy = 'camera=(), microphone=(), ' + denied;
export const rehearsalDevicePolicy = 'camera=(self), microphone=(self), ' + denied;
