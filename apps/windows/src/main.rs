// No console window beside Bard's own.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    bard_windows::run();
}
