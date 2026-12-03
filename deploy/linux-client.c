#define _POSIX_C_SOURCE 200809L

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int launch_error(const char *message) {
    fprintf(stderr, "ramshoot-client: %s\n", message);
    return 127;
}

int main(int argc, char **argv) {
    char executable[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", executable, sizeof executable - 1);
    if (length < 0 || (size_t)length == sizeof executable - 1) {
        return launch_error("could not locate the installed game");
    }
    executable[length] = '\0';
    char *slash = strrchr(executable, '/');
    if (!slash) {
        return launch_error("could not locate the installed game directory");
    }
    *slash = '\0';

    char launcher[PATH_MAX];
    char image[PATH_MAX];
    int launcher_length = snprintf(launcher, sizeof launcher, "%s/libexec/hirsel", executable);
    int image_length = snprintf(image, sizeof image, "%s/libexec/ramshoot-game", executable);
    if (launcher_length < 0 || (size_t) launcher_length >= sizeof launcher ||
        image_length < 0 || (size_t) image_length >= sizeof image) {
        return launch_error("installation path is too long");
    }

    char **arguments = calloc((size_t)argc + 5, sizeof *arguments);
    if (!arguments) {
        return launch_error("could not allocate launcher arguments");
    }
    arguments[0] = launcher;
    arguments[1] = "launcher";
    arguments[2] = "run";
    arguments[3] = image;
    arguments[4] = "--";
    for (int i = 1; i < argc; ++i) {
        arguments[i + 4] = argv[i];
    }
    // Hirsel resolves the game's Dir(".") grant at launch.
    if (chdir(*executable ? executable : "/") != 0) {
        perror("ramshoot-client: open installation directory");
        free(arguments);
        return 127;
    }
    execv(launcher, arguments);
    perror("ramshoot-client: start Hirsel launcher");
    free(arguments);
    return 127;
}
