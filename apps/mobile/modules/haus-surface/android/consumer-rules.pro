# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
# The background task keeps its work in a database of Room 2.6, which makes it with a constructor
# that R8 cannot see and takes away. The release build then ended before its first screen.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
