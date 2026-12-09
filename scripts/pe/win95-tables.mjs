/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/** Stock Windows 95 RTM (4.00.950, August 1995) static IAT DLL & export tables. */

const words = (text) => new Set(text.trim().split(/\s+/));

export const WIN95_RTM_ALLOWED_DLLS = words(`
  kernel32.dll user32.dll gdi32.dll advapi32.dll shell32.dll
  comdlg32.dll wsock32.dll winmm.dll crtdll.dll
`);

export const WIN95_FORBIDDEN_DLLS = words(`
  msvcrt.dll ws2_32.dll crypt32.dll msimg32.dll d3d9.dll opengl32.dll
  dwmapi.dll shcore.dll bcrypt.dll bcryptprimitives.dll ole32.dll
  oleaut32.dll ntdll.dll imm32.dll uxtheme.dll wtsapi32.dll unicows.dll
  progwrp.dll ucrtbase.dll d3d11.dll dxgi.dll dwrite.dll dcomp.dll
  combase.dll shlwapi.dll psapi.dll iphlpapi.dll userenv.dll
`);

export const FORBIDDEN_DLL_PREFIXES = ['api-ms-win-', 'ext-ms-win-', 'vcruntime140', 'msvcp140'];

export const CRTDLL_WIN95_RTM_EXPORTS = words(`
  abort abs acos asctime asin atan atan2 atexit atof atoi atol bsearch calloc
  ceil clearerr clock cos cosh ctime difftime div exit exp fabs fclose feof
  ferror fflush fgetc fgetpos fgets floor fmod fopen fprintf fputc fputs fread
  free freopen frexp fscanf fseek fsetpos ftell fwrite getc getchar getenv
  gets gmtime isalnum isalpha iscntrl isdigit isgraph islower isprint ispunct
  isspace isupper isxdigit labs ldexp ldiv localeconv localtime log log10
  longjmp malloc mblen mbstowcs mbtowc memchr memcmp memcpy memmove memset
  mktime modf perror pow printf putc putchar puts qsort raise rand realloc
  remove rename rewind scanf setbuf setlocale setvbuf signal sin sinh sprintf
  sqrt srand sscanf strcat strchr strcmp strcoll strcpy strcspn strerror
  strftime strlen strncat strncmp strncpy strpbrk strrchr strspn strstr strtod
  strtok strtol strtoul strxfrm system tan tanh time tmpfile tmpnam tolower
  toupper ungetc vfprintf vprintf vsprintf wcstombs wctomb _beginthread
  _beginthreadex _endthread _endthreadex _errno _exit _fileno _fstat _getcwd
  _getpid _iob_dll _isatty _lseek _msize _open _read _setmode _snprintf _stat
  _strdup _stricmp _strnicmp _vsnprintf _write _close _chmod _access _unlink
  _mkdir _rmdir _chdir _putenv _tzset
`);

export const WSOCK32_WIN95_RTM_EXPORTS = words(`
  accept bind closesocket connect getpeername getsockname getsockopt htonl
  htons inet_addr inet_ntoa ioctlsocket listen ntohl ntohs recv recvfrom
  select send sendto setsockopt shutdown socket gethostbyaddr gethostbyname
  gethostname getprotobyname getprotobynumber getservbyname getservbyport
  WSAStartup WSACleanup WSAGetLastError WSASetLastError WSACancelBlockingCall
  WSAIsBlocking WSAAsyncSelect WSAAsyncGetHostByName WSAAsyncGetHostByAddr
  WSACancelAsyncRequest __WSAFDIsSet
`);

export const WSOCK32_WIN95_RTM_ORDINALS = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 51, 52, 53, 54,
  55, 56, 57, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 151,
]);

// Symbols absent or stubbed on bone-stock Windows 95 RTM (4.00.950).
export const WIN95_POST_RTM_FORBIDDEN_EXPORTS = words(`
  kernel32.dll!interlockedcompareexchange kernel32.dll!interlockedexchangeadd
  kernel32.dll!tryentercriticalsection kernel32.dll!switchtothread
  kernel32.dll!lockfileex kernel32.dll!unlockfileex kernel32.dll!cancelio
  kernel32.dll!cancelioex kernel32.dll!createwaitabletimera
  kernel32.dll!openwaitabletimera kernel32.dll!setwaitabletimer
  kernel32.dll!cancelwaitabletimer kernel32.dll!getsystemtimeasfiletime
  kernel32.dll!isdebuggerpresent kernel32.dll!isprocessorfeaturepresent
  kernel32.dll!getfilesizeex kernel32.dll!setfilepointerex
  kernel32.dll!getmodulehandleexa kernel32.dll!heapsetinformation
  kernel32.dll!attachconsole kernel32.dll!addvectoredexceptionhandler
  kernel32.dll!removevectoredexceptionhandler kernel32.dll!rtlcapturecontext
  kernel32.dll!encodepointer kernel32.dll!decodepointer kernel32.dll!flsalloc
  kernel32.dll!flsgetvalue kernel32.dll!flssetvalue kernel32.dll!flsfree
  kernel32.dll!initializecriticalsectionandspincount
  kernel32.dll!initializecriticalsectionex kernel32.dll!initializesrwlock
  kernel32.dll!acquiresrwlockexclusive kernel32.dll!releasesrwlockexclusive
  kernel32.dll!acquiresrwlockshared kernel32.dll!releasesrwlockshared
  kernel32.dll!initonceexecuteonce kernel32.dll!sleepconditionvariablecs
  kernel32.dll!sleepconditionvariablesrw kernel32.dll!wakeconditionvariable
  kernel32.dll!wakeallconditionvariable kernel32.dll!waitonaddress
  kernel32.dll!wakebyaddresssingle kernel32.dll!wakebyaddressall
  kernel32.dll!createiocompletionport kernel32.dll!getqueuedcompletionstatus
  kernel32.dll!postqueuedcompletionstatus kernel32.dll!movefileexa
  kernel32.dll!createhardlinka kernel32.dll!createsymboliclinka
  kernel32.dll!getlongpathnamea kernel32.dll!findfirstfileexa
  kernel32.dll!getdiskfreespaceexa kernel32.dll!getprocesstimes
  kernel32.dll!getsystemtimes kernel32.dll!gettickcount64
  kernel32.dll!setthreadstackguarantee kernel32.dll!getprocessaffinitymask
  kernel32.dll!setprocessaffinitymask kernel32.dll!openthread
  kernel32.dll!signalobjectandwait kernel32.dll!queueuserapc
  kernel32.dll!createtimerqueue kernel32.dll!registerwaitforsingleobject
  kernel32.dll!getfinalpathnamebyhandlea
  kernel32.dll!setfileinformationbyhandle
  kernel32.dll!getfileinformationbyhandleex
  kernel32.dll!getsystemtimepreciseasfiletime kernel32.dll!comparestringordinal
  user32.dll!monitorfromwindow user32.dll!monitorfrompoint
  user32.dll!monitorfromrect user32.dll!getmonitorinfoa
  user32.dll!enumdisplaymonitors user32.dll!trackmouseevent
  user32.dll!tounicode user32.dll!tounicodeex user32.dll!sendinput
  user32.dll!setlayeredwindowattributes user32.dll!updatelayeredwindow
  user32.dll!getguiresources user32.dll!animatewindow user32.dll!flashwindowex
  user32.dll!getwindowinfo user32.dll!realgetwindowclassa
  user32.dll!getancestor user32.dll!setprocessdpiaware
  user32.dll!setprocessdpiawarenesscontext user32.dll!getdpiforwindow
  user32.dll!getsystemmetricsfordpi advapi32.dll!systemfunction036
  advapi32.dll!cryptacquirecontexta advapi32.dll!cryptreleasecontext
  advapi32.dll!cryptgenrandom advapi32.dll!credreada advapi32.dll!credwritea
  advapi32.dll!creddeletea advapi32.dll!credfree advapi32.dll!reggetvaluea
  shell32.dll!shgetspecialfolderpatha shell32.dll!shgetfolderpatha
  shell32.dll!shopenfolderandselectitems shell32.dll!shgetknownfolderpath
  shell32.dll!setcurrentprocessexplicitappusermodelid wsock32.dll!wsaioctl
  wsock32.dll!wsasocketa wsock32.dll!wsarecv wsock32.dll!wsasend
  wsock32.dll!getaddrinfo wsock32.dll!freeaddrinfo
`);
