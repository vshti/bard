package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles

/**
 * Everything that keeps and sends the place. There must be only one in the process, as two would write
 * over each other's file and race for Drive: get it from `sharedKeep`, and make no part of it yourself.
 */
class Keep(disk: Disk, val files: AppFiles, clock: Clock, retry: Retry) {
    val store = PlaceStore(disk, clock)
    val ownership = Ownership(store, clock, retry)
    val sender = Sender(store, files, ownership, clock, retry)
}
